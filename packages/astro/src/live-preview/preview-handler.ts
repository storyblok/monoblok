import type { LivePreviewHandler, ServerAttributeSnapshot, Story } from "@storyblok/live-preview";
import { createLivePreviewHandler } from "@storyblok/live-preview";
import { getNewHTMLBody } from "./get-new-html-body";
import { recordRenderedIslands, unmountDetachedIslands, updateIsland } from "./islands";

const LIVE_PREVIEW_UPDATING_EVENT = "storyblok-live-preview-updating";
const LIVE_PREVIEW_UPDATED_EVENT = "storyblok-live-preview-updated";
/**
 * Window properties of the inline script in `<StoryblokPreview liveUpdate />`:
 * the attributes it recorded before the page's scripts changed them, and the
 * function that stops recording. Keep them in sync with `StoryblokPreview.astro`.
 */
export const SERVER_ATTRIBUTES_KEY = "__storyblokServerAttributes";
export const STOP_RECORDING_KEY = "__storyblokStopRecordingServerAttributes";

/**
 * Creates Storyblok's live-preview handler for Astro's server-rendered pages.
 *
 * Astro owns the POST payload and server-data conventions, while the shared
 * live-preview package owns scheduling, cancellation, and DOM morphing.
 */
export function createPreviewHandler(
  options: { debounceMs?: number } = {},
): LivePreviewHandler<Story> {
  let islands: Element[] = [];
  const serverAttributes = readServerAttributes();
  return createLivePreviewHandler({
    currentRoot: () => document.body,
    update: async ({ story, signal }) => {
      const body = await getNewHTMLBody(story, signal);
      recordRenderedIslands(body);
      return body;
    },
    debounceMs: options.debounceMs,
    // As in v10, an edit keeps client attribute changes (an opened `<details>`)
    // instead of resetting them on every keystroke.
    morph: {
      mergeClientAttributes: true,
      onBeforeElUpdated: (fromEl, toEl) => updateIsland(fromEl, toEl, serverAttributes),
    },
    serverAttributes,
    onBeforeUpdate: (story) => {
      islands = Array.from(document.querySelectorAll("astro-island"));
      return !dispatchStoryblokEvent(LIVE_PREVIEW_UPDATING_EVENT, { story }, true).defaultPrevented;
    },
    onUpdated: (story) => {
      unmountDetachedIslands(islands);
      islands = [];
      dispatchStoryblokEvent(LIVE_PREVIEW_UPDATED_EVENT, { story });
    },
    onError: (error) => {
      console.error("[storyblok] Failed to update live preview:", error);
    },
    onReload: () => {
      location.reload();
    },
  });
}

/**
 * Attributes page scripts changed after the inline script recorded them are
 * client state. The inline script records an element parsed after it only once
 * one of its attributes changes, and doesn't run at all when a CSP blocks it, so
 * every element without a record gets its current attributes: from here on,
 * changes to them (an opened `<details>`) are client state too.
 */
function readServerAttributes(): ServerAttributeSnapshot {
  const stopRecording: unknown = Reflect.get(window, STOP_RECORDING_KEY);
  if (typeof stopRecording === "function") {
    stopRecording();
  }
  const snapshot: unknown = Reflect.get(window, SERVER_ATTRIBUTES_KEY);
  const serverAttributes =
    snapshot instanceof WeakMap ? snapshot : new WeakMap<Element, ReadonlyMap<string, string>>();
  for (const element of [document.body, ...Array.from(document.body.querySelectorAll("*"))]) {
    if (!serverAttributes.has(element)) {
      serverAttributes.set(
        element,
        new Map(Array.from(element.attributes, (attribute) => [attribute.name, attribute.value])),
      );
    }
  }
  return serverAttributes;
}

function dispatchStoryblokEvent<T>(name: string, detail?: T, cancelable = false): CustomEvent<T> {
  const event = new CustomEvent<T>(name, { detail, cancelable });
  document.dispatchEvent(event);
  return event;
}
