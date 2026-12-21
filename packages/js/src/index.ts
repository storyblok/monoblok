import { onStoryblokEditorEvent } from "@storyblok/live-preview";
import type { LivePreviewOptions } from "@storyblok/live-preview";

import type { ISbStoryData, StoryblokComponentType } from "./types";

/**
 * Calls `cb` with the story the Visual Editor sends while it is being edited,
 * if the page is the Visual Editor preview of the story with this `id`. Saving
 * or publishing reloads the page.
 *
 * @returns A function that stops listening.
 * @deprecated Use `onStoryblokEditorEvent` instead. Removed in the next major version.
 * @todo(next-major): Remove `useStoryblokBridge` and `registerStoryblokBridge`.
 */
export const useStoryblokBridge = <
  T extends StoryblokComponentType<string> = ISbStoryData["content"],
>(
  id: number,
  cb: (newStory: ISbStoryData<T>) => void,
  options: LivePreviewOptions = {},
): (() => void) => {
  if (typeof window === "undefined") {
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
  }, options);
};

/**
 * Alias of `useStoryblokBridge`.
 *
 * @deprecated Use `onStoryblokEditorEvent` instead. Removed in the next major version.
 */
export const registerStoryblokBridge = useStoryblokBridge;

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
