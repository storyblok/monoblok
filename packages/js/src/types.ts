import type { Component, ContentApiClient, ContentApiClientConfig } from "@storyblok/api-client";

import type { StoryblokComponentType } from "./story";

export type { ISbStoryData, StoryblokComponentType } from "./story";

/** The `@storyblok/api-client` instance that `storyblokInit` creates with `apiPlugin`. */
export type StoryblokApiClient<
  ThrowOnError extends boolean = true,
  InlineRelations extends boolean = true,
  InlineLinks extends boolean = true,
> = ContentApiClient<Component, Record<never, never>, InlineRelations, ThrowOnError, InlineLinks>;

/** The `@storyblok/api-client` options. `accessToken` can also be set on `storyblokInit`. */
export type StoryblokClientOptions<
  ThrowOnError extends boolean = boolean,
  InlineRelations extends boolean = boolean,
  InlineLinks extends boolean = boolean,
> = Omit<ContentApiClientConfig<ThrowOnError, InlineRelations, InlineLinks>, "accessToken"> & {
  accessToken?: string;
};

/**
 * The `storyblok-js-client` options of version 6.
 *
 * @deprecated Use `clientOptions` instead. Only `accessToken` and `region` still
 * take effect; every other option is ignored. Removed in the next major version.
 * @todo(next-major): Remove `apiOptions`.
 */
export interface StoryblokApiOptions {
  accessToken?: string;
  region?: ContentApiClientConfig["region"];
  [option: string]: unknown;
}

export interface SbInitResult<
  ThrowOnError extends boolean = true,
  InlineRelations extends boolean = true,
  InlineLinks extends boolean = true,
> {
  storyblokApi?: StoryblokApiClient<ThrowOnError, InlineRelations, InlineLinks>;
}

export type SbPluginFactory = (options: SbSDKOptions<boolean, boolean, boolean>) => any;
export type SbBlokKeyDataTypes = string | number | object | boolean | undefined;

export interface SbBlokData extends StoryblokComponentType<string> {
  [index: string]: SbBlokKeyDataTypes;
}

export interface SbSDKOptions<
  ThrowOnError extends boolean = true,
  InlineRelations extends boolean = true,
  InlineLinks extends boolean = true,
> {
  /** Set to `false` to turn off live updates from the Visual Editor. @default true */
  bridge?: boolean;
  accessToken?: string;
  use?: any[];
  /**
   * The `@storyblok/api-client` options. Requests throw on an error, and
   * relations and links are inlined, unless you turn that off here.
   */
  clientOptions?: StoryblokClientOptions<ThrowOnError, InlineRelations, InlineLinks>;
  /** @deprecated Use `clientOptions` instead. Removed in the next major version. */
  apiOptions?: StoryblokApiOptions;
}

/**
 * The options of `useStoryblokBridge`.
 *
 * @deprecated Use `LivePreviewOptions` with `onStoryblokEditorEvent` instead.
 * Removed in the next major version.
 */
export interface StoryblokBridgeConfigV2 {
  resolveRelations?: string | string[];
  customParent?: string;
  preventClicks?: boolean;
  resolveLinks?: "url" | "story" | "0" | "1" | "link";
  fallbackLang?: string;
}
