import { onStoryblokEditorEvent } from "@storyblok/live-preview";
import type { LivePreviewOptions } from "@storyblok/live-preview";

import type {
  ISbStoryData,
  SbInitResult,
  SbSDKOptions,
  StoryblokBridgeConfigV2,
  StoryblokComponentType,
} from "./types";

let bridgeEnabled = true;

const toLivePreviewOptions = ({
  resolveRelations,
  resolveLinks,
  ...rest
}: StoryblokBridgeConfigV2): LivePreviewOptions => ({
  ...rest,
  resolveRelations:
    typeof resolveRelations === "string" ? resolveRelations.split(",") : resolveRelations,
  // The bridge accepts "link" at runtime and the docs list it, but its types omit it.
  resolveLinks: resolveLinks as LivePreviewOptions["resolveLinks"],
});

/**
 * Calls `cb` with the story the Visual Editor sends while it is being edited,
 * if the page is the Visual Editor preview of the story with this `id`. Saving
 * or publishing reloads the page.
 *
 * @returns A function that stops listening.
 * @deprecated Use `onStoryblokEditorEvent` instead. Removed in the next major version.
 * @todo(next-major): Remove `useStoryblokBridge` and `registerStoryblokBridge`.
 */
export const useStoryblokBridge = <T extends StoryblokComponentType<string> = any>(
  id: number,
  cb: (newStory: ISbStoryData<T>) => void,
  options: StoryblokBridgeConfigV2 = {},
): (() => void) => {
  if (!bridgeEnabled || typeof window === "undefined") {
    return () => {};
  }
  const editedStoryId = new URL(window.location.href).searchParams.get("_storyblok");
  if (editedStoryId === null || Number(editedStoryId) !== id) {
    return () => {};
  }
  return onStoryblokEditorEvent((story) => {
    // Skip events without content: the Visual Editor sends them while it shows
    // an older version of the story.
    if (story.id === id && story.content) {
      // The caller chooses `T`; the bridge doesn't check the story against it.
      cb(story as unknown as ISbStoryData<T>);
    }
  }, toLivePreviewOptions(options));
};

/** @deprecated Use `onStoryblokEditorEvent` instead. Removed in the next major version. */
export const registerStoryblokBridge = useStoryblokBridge;

export const storyblokInit = <
  ThrowOnError extends boolean = true,
  InlineRelations extends boolean = true,
  InlineLinks extends boolean = true,
>(
  pluginOptions: SbSDKOptions<ThrowOnError, InlineRelations, InlineLinks> = {},
): SbInitResult<ThrowOnError, InlineRelations, InlineLinks> => {
  const { bridge, use = [] } = pluginOptions;

  let result: SbInitResult<ThrowOnError, InlineRelations, InlineLinks> = {};
  use.forEach((pluginFactory: any) => {
    result = { ...result, ...pluginFactory(pluginOptions) };
  });

  bridgeEnabled = bridge !== false;

  return result;
};

export { default as apiPlugin } from "./api";

// Re-exported so users can create a client and check for its errors without
// installing `@storyblok/api-client` themselves.
export { ClientError, createApiClient } from "@storyblok/api-client";
export type { ContentApiClient, ContentApiClientConfig } from "@storyblok/api-client";

export { editableField, onStoryblokEditorEvent, storyblokEditable } from "@storyblok/live-preview";
export type { BridgeParams, LivePreviewOptions, LivePreviewStory } from "@storyblok/live-preview";

export type * from "./types";

// Re-exporting same exports from @storyblok/richtext
export { buildStoryblokImage, renderRichText, splitTableRows } from "@storyblok/richtext";

export type {
  StoryblokRichTextDoc,
  StoryblokRichTextImageOptions,
  StoryblokRichTextMark,
  StoryblokRichTextNode,
  StoryblokRichTextProps,
  StoryblokRichTextRenderContext,
  StoryblokRichTextRendererMap,
} from "@storyblok/richtext";
