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
    typeof resolveRelations === "string"
      ? resolveRelations
          .split(",")
          .map((relation) => relation.trim())
          .filter(Boolean)
      : resolveRelations,
  // The Preview Bridge passes its options to the Visual Editor as they are,
  // and the editor accepts "link", but the bridge's types omit it.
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
export const useStoryblokBridge = <
  T extends StoryblokComponentType<string> = ISbStoryData["content"],
>(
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

/**
 * Alias of `useStoryblokBridge`.
 *
 * @deprecated Use `onStoryblokEditorEvent` instead. Removed in the next major version.
 */
export const registerStoryblokBridge = useStoryblokBridge;

/**
 * Runs the plugins in `use` and returns their merged results, such as the
 * `storyblokApi` that `apiPlugin` creates.
 *
 * @deprecated Use `createApiClient` to create the client and
 * `onStoryblokEditorEvent` for live updates instead. Removed in the next major version.
 * @todo(next-major): Remove `storyblokInit`, `apiPlugin` and their types.
 */
export const storyblokInit = (pluginOptions: SbSDKOptions = {}): SbInitResult => {
  const { bridge, accessToken, use = [], apiOptions = {} } = pluginOptions;
  const options = {
    bridge,
    apiOptions: { ...apiOptions, accessToken: apiOptions.accessToken || accessToken },
  };

  let result: SbInitResult = {};
  for (const pluginFactory of use) {
    result = { ...result, ...pluginFactory(options) };
  }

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
