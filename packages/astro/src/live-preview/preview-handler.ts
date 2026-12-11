import type { LivePreviewHandler, Story } from "@storyblok/live-preview";
import { createLivePreviewHandler } from "@storyblok/live-preview";
import { getNewHTMLBody } from "./get-new-html-body";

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
  // Attributes page scripts changed after the inline script recorded them are
  // client state. Without that record, the current DOM is the server render.
  const stopRecording: unknown = Reflect.get(window, STOP_RECORDING_KEY);
  if (typeof stopRecording === "function") {
    stopRecording();
  }
  const snapshot: unknown = Reflect.get(window, SERVER_ATTRIBUTES_KEY);
  return createLivePreviewHandler({
    currentRoot: () => document.body,
    update: ({ story, signal }) => getNewHTMLBody(story, signal),
    debounceMs: options.debounceMs,
    // As in v10, an edit keeps client attribute changes (an opened `<details>`)
    // instead of resetting them on every keystroke.
    morph: { mergeClientAttributes: true, onBeforeElUpdated: keepIslandAttributes },
    serverAttributes: snapshot instanceof WeakMap ? snapshot : undefined,
    onBeforeUpdate: (story) =>
      !dispatchStoryblokEvent(LIVE_PREVIEW_UPDATING_EVENT, { story }, true).defaultPrevented,
    onUpdated: (story) => {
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
 * Keeps the attributes of an `<astro-island>` as they are. A new `props`
 * makes the island hydrate again while the morph rewrites its HTML, and a
 * restored `ssr` marks a hydrated island as unhydrated, so an island's
 * attributes don't follow the server render yet.
 */
function keepIslandAttributes(fromEl: Element, toEl: Element): boolean {
  if (fromEl.localName !== "astro-island") {
    return true;
  }
  for (const name of toEl.getAttributeNames()) {
    if (!fromEl.hasAttribute(name)) {
      toEl.removeAttribute(name);
    }
  }
  for (const { name, value } of Array.from(fromEl.attributes)) {
    toEl.setAttribute(name, value);
  }
  return true;
}

function dispatchStoryblokEvent<T>(name: string, detail?: T, cancelable = false): CustomEvent<T> {
  const event = new CustomEvent<T>(name, { detail, cancelable });
  document.dispatchEvent(event);
  return event;
}
