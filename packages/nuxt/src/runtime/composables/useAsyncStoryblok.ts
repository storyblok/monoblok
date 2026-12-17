import type { AsyncData, AsyncDataOptions, NuxtError } from "#app";
import { createError, onNuxtReady, useAsyncData, useRuntimeConfig } from "#app";
import { ClientError, useStoryblokBridge, useStoryblokClient } from "@storyblok/vue";
import type {
  LivePreviewOptions,
  StoryblokResolveLinks,
  StoryblokStory,
  StoryblokStoryQuery,
} from "@storyblok/vue";
import {
  computed,
  type ComputedRef,
  type MaybeRefOrGetter,
  onScopeDispose,
  type Ref,
  toValue,
  watch,
} from "vue";
import type { AllModuleOptions } from "../../types";

/**
 * The `query` that `useAsyncStoryblok` passes to `client.stories.get`, with
 * `resolve_relations` and `resolve_links` captured so they type the story.
 */
export type UseAsyncStoryblokQuery<
  TResolveRelations extends string | undefined = undefined,
  TResolveLinks extends StoryblokResolveLinks = undefined,
> = Omit<StoryblokStoryQuery, "resolve_relations" | "resolve_links"> & {
  /** A comma-separated string or an array, such as `"article.author"` or `["article.author"]`. */
  resolve_relations?: TResolveRelations | readonly NonNullable<TResolveRelations>[];
  resolve_links?: TResolveLinks;
};

/**
 * Options for the useAsyncStoryblok composable.
 * Extends Nuxt's AsyncDataOptions with Storyblok-specific configuration.
 */
export interface UseAsyncStoryblokOptions<
  TResolveRelations extends string | undefined = undefined,
  TResolveLinks extends StoryblokResolveLinks = undefined,
> extends AsyncDataOptions<StoryblokStory<TResolveRelations, TResolveLinks>> {
  /**
   * The `query` passed to `client.stories.get`.
   *
   * Accepts a plain object, a ref, a computed, or a getter. The story is fetched
   * again when the value changes.
   */
  api: MaybeRefOrGetter<UseAsyncStoryblokQuery<TResolveRelations, TResolveLinks>>;
  /**
   * Live preview options for Visual Editor updates.
   *
   * Optional: when omitted, live updates are still enabled and inherit
   * `resolve_relations` and `resolve_links` from the `api` options.
   * Pass `false` to disable live updates entirely.
   */
  bridge?: LivePreviewOptions | false;
}

interface AsyncDataExecuteOptions {
  dedupe?: "cancel" | "defer";
}

export interface UseAsyncStoryblokResult<
  TResolveRelations extends string | undefined = undefined,
  TResolveLinks extends StoryblokResolveLinks = undefined,
> {
  /** The story, read-only. `undefined` when not loaded. */
  story: ComputedRef<StoryblokStory<TResolveRelations, TResolveLinks> | undefined>;
  /**
   * The same story as `story`, under the name `useAsyncData` uses. Prefer `story`
   * to read it, and assign to `data` to replace it.
   * In Nuxt 3: null when not loaded. In Nuxt 4: undefined when not loaded.
   */
  data: Ref<StoryblokStory<TResolveRelations, TResolveLinks> | null | undefined>;
  pending: Ref<boolean>;
  /** In Nuxt 3: null when no error. In Nuxt 4: undefined when no error. */
  error: Ref<NuxtError<unknown> | null | undefined>;
  refresh: (opts?: AsyncDataExecuteOptions) => Promise<void>;
  execute: (opts?: AsyncDataExecuteOptions) => Promise<void>;
  clear: () => void;
}

/**
 * Creates a stable string representation of an object by sorting its keys.
 * This ensures consistent caching keys for useAsyncData regardless of property order.
 */
const stableStringify = (obj: Record<string, unknown>): string => {
  const sortedObj: Record<string, unknown> = {};
  for (const key of Object.keys(obj).sort()) {
    sortedObj[key] = obj[key];
  }
  return JSON.stringify(sortedObj);
};

const toRelations = (value: string | readonly string[] | undefined): string[] | undefined =>
  (typeof value === "string" ? value.split(",") : value)
    ?.map((relation) => relation.trim())
    .filter(Boolean);

/**
 * Gives a `ClientError` the status code Nuxt reads, so a missing story is a 404.
 * Nuxt reports an error without a top-level `statusCode` as a 500.
 */
const toNuxtError = (error: unknown): unknown =>
  error instanceof ClientError
    ? createError({
        // The status is 0 when the API gave no HTTP answer.
        statusCode: error.response.status || 500,
        statusMessage: error.response.statusText,
        message: error.message,
        cause: error,
      })
    : error;

/**
 * Composable for fetching a Storyblok story with async data handling and live preview support.
 *
 * It fetches with the `@storyblok/api-client` instance the module passes to
 * the `StoryblokVue` plugin, so the story is fetched once on the server and
 * reused from the Nuxt payload when the page hydrates. In the Visual Editor,
 * the story updates live.
 *
 * The story is typed by the client registered in `@storyblok/vue`'s `Register`
 * and by the `resolve_relations` and `resolve_links` values in `api`.
 *
 * @param slug - The story's full slug (e.g., 'home', 'blog/my-post'), as a string, a ref,
 * a computed, or a getter. The story is fetched again when the value changes.
 * @param options - Configuration options for AsyncData, API calls and live preview
 *
 * @example
 * ```vue
 * <script setup>
 * const { story, error } = await useAsyncStoryblok('home', {
 *   api: { version: 'draft', resolve_relations: 'featured-posts.posts' },
 * })
 * </script>
 *
 * <template>
 *   <StoryblokBlock v-if="story" :block="story.content" />
 * </template>
 * ```
 */
export async function useAsyncStoryblok<
  const TResolveRelations extends string | undefined = undefined,
  const TResolveLinks extends StoryblokResolveLinks = undefined,
>(
  slug: MaybeRefOrGetter<string>,
  options: UseAsyncStoryblokOptions<TResolveRelations, TResolveLinks>,
): Promise<UseAsyncStoryblokResult<TResolveRelations, TResolveLinks>> {
  type TStory = StoryblokStory<TResolveRelations, TResolveLinks>;

  // Nuxt types the runtime config from the module's defaults, which leave out
  // the optional options.
  const storyblok: Partial<AllModuleOptions> | undefined = useRuntimeConfig().public.storyblok;
  // Without the module's plugin, the user installs `StoryblokVue` with their own
  // client. `usePlugin: false` is the deprecated name for `enableSudoMode: true`.
  const hasOwnClient = storyblok?.enableSudoMode || storyblok?.usePlugin === false;
  if (storyblok?.enableServerClient && !hasOwnClient) {
    throw new Error(
      "useAsyncStoryblok has no client while storyblok.enableServerClient is enabled: it keeps the access token server-only. Fetch with the server-side client from '#storyblok/server' instead.",
    );
  }
  const client = useStoryblokClient();
  const { api, bridge, ...rest } = options;
  const uniqueKey = (): string => `${toValue(slug)}::${stableStringify(toValue(api))}`;

  // Vue ties `watch` and `onScopeDispose` to the component only before the first
  // `await`, so register the cleanup of everything set up after it here.
  let disposed = false;
  let stopWatch: (() => void) | undefined;
  let stopBridge: (() => void) | undefined;
  if (import.meta.client && bridge !== false) {
    onScopeDispose(() => {
      disposed = true;
      stopWatch?.();
      stopBridge?.();
    });
  }

  const result = (await useAsyncData(
    uniqueKey,
    async (): Promise<TStory> => {
      const { resolve_relations, ...query } = toValue(api);
      try {
        const { data } = await client.stories.get(toValue(slug), {
          // The API takes a comma-separated string, not repeated parameters.
          query: { ...query, resolve_relations: toRelations(resolve_relations)?.join(",") },
          throwOnError: true,
        });
        return data.story;
      } catch (error) {
        throw toNuxtError(error);
      }
    },
    rest,
  )) as AsyncData<TStory, NuxtError<unknown>>;

  // Register live updates (client-side only). Use watch instead of onMounted:
  // lifecycle hooks must be registered before the first await in async setup,
  // but we need the story id, which is known only after it.
  if (import.meta.client && bridge !== false && !disposed) {
    // Inherit resolve_relations and resolve_links from the query, so live
    // updates resolve the same relations and links as the fetched story. The
    // bridge doesn't accept the API's `"link"` value, so that one falls back
    // to the bridge's default.
    const toBridgeOptions = (): LivePreviewOptions => {
      const query = toValue(api);
      return {
        ...bridge,
        resolveRelations: bridge?.resolveRelations ?? toRelations(query.resolve_relations),
        resolveLinks:
          bridge?.resolveLinks ??
          (query.resolve_links === "link" ? undefined : query.resolve_links),
      };
    };
    let registeredKey: string | undefined;
    let registrationCount = 0;

    stopWatch = watch(
      // A string, so content edits, which replace the story, don't register again.
      () => {
        const { resolveRelations, resolveLinks } = toBridgeOptions();
        const storyId = result.data.value?.id;
        return storyId && JSON.stringify([storyId, resolveRelations, resolveLinks]);
      },
      (key) => {
        const storyId = result.data.value?.id;
        if (!key || !storyId || key === registeredKey) {
          return;
        }
        registeredKey = key;
        const registration = ++registrationCount;
        stopBridge?.();
        stopBridge = undefined;
        // Defer until the app is ready: on prerendered pages with a query string, Nuxt
        // hydrates on the bare path and only restores the real URL on `app:suspense:resolve`.
        // `useStoryblokBridge` checks the URL's `_storyblok` param when registering, so
        // registering earlier silently drops live updates.
        onNuxtReady(() => {
          // The page unmounted, or a later change replaced this registration.
          if (disposed || registration !== registrationCount) {
            return;
          }
          stopBridge = useStoryblokBridge<TStory>(
            storyId,
            (edited) => {
              const current = result.data.value;
              if (!current) {
                return;
              }
              // In Nuxt 4, data is a shallowRef: replace the object to trigger reactivity.
              result.data.value = { ...current, content: edited.content ?? current.content };
            },
            toBridgeOptions(),
          );
        });
      },
      { immediate: true },
    );
  }

  return {
    data: result.data,
    pending: result.pending,
    error: result.error,
    refresh: result.refresh,
    execute: result.execute,
    clear: result.clear,
    story: computed(() => result.data.value ?? undefined),
  };
}
