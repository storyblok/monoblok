import type { LivePreviewOptions } from "@storyblok/live-preview";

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
 * The options of `useStoryblokBridge`: an alias of `LivePreviewOptions`.
 *
 * @deprecated Use `LivePreviewOptions` instead. Removed in the next major version.
 * @todo(next-major): Remove `StoryblokBridgeConfigV2` with `useStoryblokBridge`.
 */
export type StoryblokBridgeConfigV2 = LivePreviewOptions;
