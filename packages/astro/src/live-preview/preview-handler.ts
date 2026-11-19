import type { LivePreviewHandler, Story } from "@storyblok/live-preview";
import { createLivePreviewHandler } from "@storyblok/live-preview";
import { getNewHTMLBody } from "./get-new-html-body";
import { unmountDetachedIslands, updateIsland } from "./islands";

const LIVE_PREVIEW_UPDATING_EVENT = "storyblok-live-preview-updating";
const LIVE_PREVIEW_UPDATED_EVENT = "storyblok-live-preview-updated";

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
  return createLivePreviewHandler({
    currentRoot: () => document.body,
    update: ({ story, signal }) => getNewHTMLBody(story, signal),
    debounceMs: options.debounceMs,
    // As in v10, an edit keeps client attribute changes (an opened `<details>`)
    // instead of resetting them on every keystroke.
    morph: { preserveElementAttributes: true, onBeforeElUpdated: updateIsland },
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

function dispatchStoryblokEvent<T>(name: string, detail?: T, cancelable = false): CustomEvent<T> {
  const event = new CustomEvent<T>(name, { detail, cancelable });
  document.dispatchEvent(event);
  return event;
}
