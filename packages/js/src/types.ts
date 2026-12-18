import type { Component, ContentApiClient, ContentApiClientConfig } from "@storyblok/api-client";

import type { StoryblokComponentType } from "./story";

export type { ISbStoryData, StoryblokComponentType } from "./story";

/** A value of a {@link StoryblokBlockData} field. */
export type StoryblokBlockDataValue = string | number | object | boolean | null | undefined;

/** A block in a story's content. */
export interface StoryblokBlockData extends StoryblokComponentType<string> {
  [index: string]: StoryblokBlockDataValue;
}

/**
 * @deprecated Use `StoryblokBlockDataValue` instead. Removed in the next major version.
 * @todo(next-major): Remove `SbBlokKeyDataTypes`.
 */
export type SbBlokKeyDataTypes = StoryblokBlockDataValue;

/**
 * @deprecated Use `StoryblokBlockData` instead. Removed in the next major version.
 * @todo(next-major): Remove `SbBlokData`.
 */
export type SbBlokData = StoryblokBlockData;

/**
 * The `storyblok-js-client` options of version 6. Only `accessToken` and
 * `region` still take effect; `apiPlugin` ignores every other option.
 *
 * @deprecated Use `createApiClient` instead. Removed in the next major version.
 * @todo(next-major): Remove `StoryblokApiOptions` with `storyblokInit`.
 */
export interface StoryblokApiOptions {
  accessToken?: string;
  region?: ContentApiClientConfig["region"];
  [option: string]: unknown;
}

/**
 * The object `storyblokInit` returns: the merged results of its plugins.
 *
 * @deprecated Use `createApiClient` instead. Removed in the next major version.
 * @todo(next-major): Remove `SbInitResult` with `storyblokInit`.
 */
export interface SbInitResult {
  /**
   * The `@storyblok/api-client` instance that `apiPlugin` creates. Requests
   * throw on an error, and relations and links are inlined.
   */
  storyblokApi?: ContentApiClient<Component, Record<never, never>, true, true, true>;
}

/**
 * The options `storyblokInit` passes to each plugin. `apiOptions.accessToken`
 * falls back to the top-level `accessToken`.
 *
 * @deprecated Use `createApiClient` instead. Removed in the next major version.
 * @todo(next-major): Remove `SbPluginOptions` with `storyblokInit`.
 */
export interface SbPluginOptions {
  bridge?: boolean;
  apiOptions: StoryblokApiOptions;
}

/**
 * A plugin for the `use` option of `storyblokInit`. `storyblokInit` merges
 * the object each plugin returns into its result.
 *
 * @deprecated Use `createApiClient` instead. Removed in the next major version.
 * @todo(next-major): Remove `SbPluginFactory` with `storyblokInit`.
 */
export type SbPluginFactory = (options: SbPluginOptions) => object | undefined;

/**
 * The options of `storyblokInit`.
 *
 * @deprecated Use `createApiClient` instead. Removed in the next major version.
 * @todo(next-major): Remove `SbSDKOptions` with `storyblokInit`.
 */
export interface SbSDKOptions {
  /**
   * Set to `false` to stop `useStoryblokBridge` from listening to the Visual
   * Editor. Doesn't affect `onStoryblokEditorEvent`.
   * @default true
   */
  bridge?: boolean;
  /** The access token `apiPlugin` creates the client with. */
  accessToken?: string;
  /** The plugins to run. Pass `apiPlugin` to get `storyblokApi`. */
  use?: SbPluginFactory[];
  /** Only `accessToken` and `region` still take effect. */
  apiOptions?: StoryblokApiOptions;
}

/**
 * The options of `useStoryblokBridge`.
 *
 * @deprecated Use `LivePreviewOptions` with `onStoryblokEditorEvent` instead.
 * Removed in the next major version.
 * @todo(next-major): Remove `StoryblokBridgeConfigV2` with `useStoryblokBridge`.
 */
export interface StoryblokBridgeConfigV2 {
  resolveRelations?: string | string[];
  customParent?: string;
  preventClicks?: boolean;
  resolveLinks?: "url" | "story" | "0" | "1" | "link";
  fallbackLang?: string;
}
