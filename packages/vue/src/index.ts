import {
  defineAsyncComponent,
  hasInjectionContext,
  inject,
  onMounted,
  onUnmounted,
  shallowRef,
} from "vue";
import type { Directive, InjectionKey, Plugin, ShallowRef } from "vue";

import {
  isBrowser,
  isInEditor,
  onStoryblokEditorEvent,
  storyblokEditable,
} from "@storyblok/live-preview";
import type { LivePreviewOptions, LivePreviewStory, Story } from "@storyblok/live-preview";

import type {
  StoryblokVueOptions,
  StoryblokRegisteredClient,
  StoryblokResolveLinks,
  StoryblokStory,
  StoryblokStoryQuery,
} from "./types";

import StoryblokBlock from "./components/StoryblokBlock.vue";
import StoryblokComponent from "./components/StoryblokComponent.vue";
import StoryblokRichText from "./components/StoryblokRichText.vue";

export { default as StoryblokBlock } from "./components/StoryblokBlock.vue";
/** @deprecated Use `StoryblokBlock` instead. */
export { default as StoryblokComponent } from "./components/StoryblokComponent.vue";

export { default as StoryblokRichText } from "./components/StoryblokRichText.vue";
export { useStoryblokRichText } from "./composables/use-storyblok-rich-text";
export type {
  StoryblokVueRichTextComponentMap,
  StoryblokVueRichTextComponentProps,
  StoryblokVueRichTextProps,
  StoryblokVueRichTextRenderContext,
} from "./rich-text-renderer";

export * from "./types";

// Re-exported so users can create the client without installing
// `@storyblok/api-client` themselves.
export { ClientError, createApiClient } from "@storyblok/api-client";
export type { ContentApiClient, ContentApiClientConfig } from "@storyblok/api-client";

export { editableField, storyblokEditable } from "@storyblok/live-preview";
export type { LivePreviewStory } from "@storyblok/live-preview";

const vEditableDirective: Directive<HTMLElement> = {
  beforeMount(el, binding) {
    if (binding.value) {
      const options = storyblokEditable(binding.value);
      if (Object.keys(options).length > 0) {
        el.setAttribute("data-blok-c", options["data-blok-c"] as string);
        el.setAttribute("data-blok-uid", options["data-blok-uid"] as string);
        el.classList.add("storyblok__outline");
      }
    }
  },
};

const CLIENT_KEY: InjectionKey<StoryblokRegisteredClient> = Symbol("storyblok-client");
let bridgeEnabled = true;

/**
 * Returns the `@storyblok/api-client` instance passed to the `StoryblokVue`
 * plugin as `client`. Call it in a component's `setup`.
 *
 * @throws When called outside `setup`, or when the plugin has no `client`.
 */
export const useStoryblokClient = (): StoryblokRegisteredClient => {
  if (!hasInjectionContext()) {
    throw new Error(
      "useStoryblokClient() can only be called in a component's setup. Elsewhere, import your client directly.",
    );
  }
  const client = inject(CLIENT_KEY, null);
  if (!client) {
    throw new Error(
      "useStoryblokClient() found no client. Pass one to the StoryblokVue plugin: app.use(StoryblokVue, { client: createApiClient({ accessToken }) }).",
    );
  }
  return client;
};

/**
 * Calls `callback` with the story the Visual Editor sends while it is being
 * edited, if the page is the Visual Editor preview of the story with this `id`.
 * Saving or publishing reloads the page, unless every active subscription on
 * the page sets `options.onChange`.
 *
 * @typeParam TStory - The story type to type the edited story's `content` by,
 *   such as `StoryblokStory` or a schema's `Story`.
 * @returns A function that stops listening.
 */
export const useStoryblokBridge = <TStory extends Story = Story>(
  id: number,
  callback: (story: LivePreviewStory<TStory>) => void,
  options: LivePreviewOptions = {},
): (() => void) => {
  if (!bridgeEnabled || !isBrowser()) {
    return () => {};
  }
  const url = new URL(window.location.href);
  const editedStoryId = url.searchParams.get("_storyblok");
  if (!isInEditor(url) || editedStoryId === null || Number(editedStoryId) !== id) {
    return () => {};
  }
  return onStoryblokEditorEvent<TStory>((story) => {
    // Skip events without content: the Visual Editor sends them while it shows
    // an older version of the story.
    if (story.id === id && story.content) {
      callback(story);
    }
  }, options);
};

const toRelations = (value: string | readonly string[] | undefined): string[] | undefined =>
  (typeof value === "string" ? value.split(",") : value)
    ?.map((relation) => relation.trim())
    .filter(Boolean);

/**
 * Fetches the story at `slug` with the plugin's client, and keeps it up to
 * date while it is edited in the Visual Editor. Call it in a component's
 * `setup`, under a `<Suspense>`.
 *
 * The story is typed by the client registered in `Register` and by the
 * `resolve_relations` and `resolve_links` values in `query`, exactly as
 * `client.stories.get` types it.
 *
 * Live updates inline resolved relations and links into the content. Create
 * the client with `inlineRelations` and `inlineLinks` when you pass
 * `resolve_relations` or `resolve_links`, so the fetched story has the same
 * shape as its live updates.
 *
 * @throws On an API error, so a `<Suspense>` boundary or error handler sees it.
 */
export const useStoryblok = async <
  const TResolveRelations extends string | undefined = undefined,
  const TResolveLinks extends StoryblokResolveLinks = undefined,
>(
  slug: string,
  query: Omit<StoryblokStoryQuery, "resolve_relations" | "resolve_links"> & {
    /** A comma-separated string or an array, such as `"article.author"` or `["article.author"]`. */
    resolve_relations?: TResolveRelations | readonly NonNullable<TResolveRelations>[];
    resolve_links?: TResolveLinks;
  } = {},
  bridgeOptions: LivePreviewOptions = {},
): Promise<ShallowRef<StoryblokStory<TResolveRelations, TResolveLinks>>> => {
  // Inject and register the lifecycle hooks before the first `await`, while
  // the component's setup is still active.
  const client = useStoryblokClient();
  let story: ShallowRef<StoryblokStory<TResolveRelations, TResolveLinks>> | undefined;

  // The API takes a comma-separated string, and the live preview an array.
  const relations = toRelations(query.resolve_relations);
  const options: LivePreviewOptions = {
    ...bridgeOptions,
    resolveRelations: bridgeOptions.resolveRelations ?? relations,
    // The bridge's options don't accept the API's `"link"` value, so that one
    // falls back to the bridge's default.
    resolveLinks:
      bridgeOptions.resolveLinks ??
      (query.resolve_links === "link" ? undefined : query.resolve_links),
  };

  let stopBridge: (() => void) | undefined;
  onMounted(() => {
    const current = story;
    if (current) {
      stopBridge = useStoryblokBridge<StoryblokStory<TResolveRelations, TResolveLinks>>(
        current.value.id,
        (edited) => {
          current.value = { ...current.value, content: edited.content ?? current.value.content };
        },
        options,
      );
    }
  });
  onUnmounted(() => stopBridge?.());

  const { data } = await client.stories.get(slug, {
    query: { ...query, resolve_relations: relations?.join(",") },
    throwOnError: true,
  });
  story = shallowRef(data.story);
  return story;
};

// Plugin
export const StoryblokVue: Plugin<[StoryblokVueOptions?]> = {
  install(app, pluginOptions: StoryblokVueOptions = {}) {
    app.directive("editable", vEditableDirective);
    app.component("StoryblokBlock", StoryblokBlock);
    app.component("StoryblokComponent", StoryblokComponent);
    app.component("StoryblokRichText", StoryblokRichText);
    if (pluginOptions.enableFallbackComponent && !pluginOptions.customFallbackComponent) {
      app.component(
        "FallbackComponent",
        defineAsyncComponent(() => import("./components/FallbackComponent.vue")),
      );
    }

    if (pluginOptions.client) {
      app.provide(CLIENT_KEY, pluginOptions.client);
    }

    // The bridge loads on the first `useStoryblokBridge` call, with that
    // call's options. Loading it here would construct a second bridge without
    // them, which drops `resolveRelations` from live updates.
    bridgeEnabled = pluginOptions.bridge !== false;

    app.provide("VueSDKOptions", pluginOptions);
  },
};

// Re-exporting same exports from @storyblok/richtext
export { buildStoryblokImage, renderRichText, splitTableRows } from "@storyblok/richtext";

export type {
  StoryblokRichTextDoc,
  StoryblokRichTextElement,
  StoryblokRichTextImageOptions,
  StoryblokRichTextInput,
  StoryblokRichTextMark,
  StoryblokRichTextMarkWithKey,
  StoryblokRichTextNode,
  StoryblokRichTextNodeWithKey,
  StoryblokRichTextProps,
  StoryblokRichTextRenderContext,
  StoryblokRichTextRenderSpec,
  StoryblokRichTextTextNode,
} from "@storyblok/richtext";

// Re-exporting helpers from @storyblok/richtext for custom component implementations.
export {
  attrsToHtmlString,
  getInnerMarks,
  getStaticChildren,
  groupLinkNodes,
  hasContent,
  isSelfClosing,
  normalizeNodes,
  processAttrs,
  resolveTag,
  styleToString,
} from "@storyblok/richtext";
