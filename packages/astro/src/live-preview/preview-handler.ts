import type { LivePreviewHandler, Story } from "@storyblok/live-preview";
import { captureServerAttributes, createLivePreviewHandler } from "@storyblok/live-preview";
import { getNewHTMLBody } from "./get-new-html-body";

const LIVE_PREVIEW_UPDATING_EVENT = "storyblok-live-preview-updating";
const LIVE_PREVIEW_UPDATED_EVENT = "storyblok-live-preview-updated";
/**
 * Window property holding the attributes `<StoryblokPreview liveUpdate />`
 * recorded with an inline script, before the page's scripts ran. Keep it in
 * sync with `StoryblokPreview.astro`.
 */
export const SERVER_ATTRIBUTES_KEY = "__storyblokServerAttributes";

/**
 * Creates Storyblok's live-preview handler for Astro's server-rendered pages.
 *
 * Astro owns the POST payload and server-data conventions, while the shared
 * live-preview package owns scheduling, cancellation, and DOM morphing.
 */
export function createPreviewHandler(
  options: { debounceMs?: number } = {},
): LivePreviewHandler<Story> {
  // Scripts that ran since the page loaded (a carousel's setup) changed the
  // DOM: their attributes are client state, not part of the server render.
  const snapshot: unknown = Reflect.get(window, SERVER_ATTRIBUTES_KEY);
  captureServerAttributes(document.body, snapshot instanceof WeakMap ? snapshot : undefined);
  return createLivePreviewHandler({
    currentRoot: () => document.body,
    update: ({ story, signal }) => getNewHTMLBody(story, signal),
    debounceMs: options.debounceMs,
    // As in v10, an edit keeps client attribute changes (an opened `<details>`)
    // instead of resetting them on every keystroke.
    morph: { preserveElementAttributes: true, onBeforeElUpdated: keepIslandAttributes },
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
