import type { Component, ContentApiClient } from "@storyblok/api-client";
import type { BridgeParams, LivePreviewOptions } from "@storyblok/live-preview";
import type StoryblokBlock from "./components/StoryblokBlock.vue";
import type StoryblokComponent from "./components/StoryblokComponent.vue";
import type { Directive } from "vue";

declare module "vue" {
  export interface GlobalComponents {
    StoryblokBlock: typeof StoryblokBlock;
    /** @deprecated Use `StoryblokBlock` instead. */
    StoryblokComponent: typeof StoryblokComponent;
  }
  export interface GlobalDirectives {
    vEditable: Directive<HTMLElement>;
  }
}

export type { BridgeParams, LivePreviewOptions };

/**
 * Any `@storyblok/api-client` instance, whatever options it was created with
 * and whatever `.withTypes<T>()` narrowed it to.
 */
export type StoryblokApiClient = ContentApiClient<
  Component,
  Record<never, never>,
  boolean,
  boolean,
  boolean
>;

/**
 * Register the type of the client you pass to the `StoryblokVue` plugin, so
 * `useStoryblokClient()` returns it as is, including its `.withTypes<T>()`
 * schema and its `inlineLinks`, `inlineRelations` and `throwOnError` options.
 *
 * @example
 * ```ts
 * const storyblok = createApiClient({
 *   accessToken,
 *   inlineRelations: true,
 *   inlineLinks: true,
 * }).withTypes<Schema>();
 *
 * declare module "@storyblok/vue" {
 *   interface Register {
 *     client: typeof storyblok;
 *   }
 * }
 * ```
 */
// oxlint-disable-next-line typescript/no-empty-object-type -- filled in by module augmentation
export interface Register {}

/**
 * The client `useStoryblokClient()` returns: the one registered in
 * {@link Register}, or {@link StoryblokApiClient} if none is.
 */
export type StoryblokRegisteredClient = Register extends { client: infer TClient }
  ? TClient
  : StoryblokApiClient;

// A type-only stand-in for the registered client, so the types below can
// instantiate its generic `stories.get` with explicit type arguments.
declare const registeredClient: StoryblokRegisteredClient;

/** The `query` that `useStoryblok` passes to `stories.get`. */
export type StoryblokStoryQuery = NonNullable<
  NonNullable<Parameters<StoryblokRegisteredClient["stories"]["get"]>[1]>["query"]
>;

/** The `resolve_links` values `useStoryblok` accepts. */
export type StoryblokResolveLinks = StoryblokStoryQuery["resolve_links"];

/**
 * The story the registered client returns for a `stories.get` call with these
 * `resolve_relations` and `resolve_links` values. With a client registered in
 * {@link Register}, its content is typed by the client's schema.
 */
export type StoryblokStory<
  TResolveRelations extends string | undefined = undefined,
  TResolveLinks extends StoryblokResolveLinks = undefined,
> = Awaited<
  ReturnType<typeof registeredClient.stories.get<true, TResolveRelations, TResolveLinks>>
>["data"]["story"];

/** A value of a {@link StoryblokBlockData} field. */
export type StoryblokBlockDataValue = string | number | object | boolean | null | undefined;

/**
 * A block in a story's content, as `<StoryblokBlock>` receives it in its
 * `block` prop and passes it on to the registered component.
 */
export interface StoryblokBlockData {
  _uid?: string;
  component?: string;
  _editable?: string;
  [index: string]: StoryblokBlockDataValue;
}

/** Options for the `StoryblokVue` plugin. */
export interface StoryblokVueOptions {
  /**
   * The `@storyblok/api-client` instance `useStoryblokClient()` returns and
   * `useStoryblok()` fetches with. Register its type in {@link Register} to
   * keep it in `useStoryblokClient()`.
   *
   * @example
   * ```ts
   * app.use(StoryblokVue, {
   *   client: createApiClient({ accessToken, inlineRelations: true, inlineLinks: true }),
   * });
   * ```
   */
  client?: StoryblokRegisteredClient;
  /**
   * Enables live updates from the Visual Editor in `useStoryblok()` and
   * `useStoryblokBridge()`. Set to `false` to turn them off. The plugin
   * doesn't load the bridge itself: it loads on the first
   * `useStoryblokBridge()` call.
   *
   * The setting applies to every app on the page, and the plugin installed
   * last decides it.
   * @default true
   */
  bridge?: boolean;
  /**
   * Show a fallback component in your frontend if a component is not registered properly.
   */
  enableFallbackComponent?: boolean;
  /**
   * Provide a custom fallback component, e.g. "CustomFallback".
   */
  customFallbackComponent?: string;
}

/** @deprecated Use `StoryblokBlockDataValue` instead. */
export type SbBlokKeyDataTypes = StoryblokBlockDataValue;

/** @deprecated Use `StoryblokBlockData` instead. */
export type SbBlokData = StoryblokBlockData;

/** @deprecated Use `StoryblokVueOptions` instead. */
export type SbVueSDKOptions = StoryblokVueOptions;
