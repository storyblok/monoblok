import type StoryblokBridge from "@storyblok/preview-bridge";
import type { BridgeParams } from "@storyblok/preview-bridge";

import { isBrowser } from "./utils/is-browser";

type BridgeModule = { default: new (options?: BridgeParams) => StoryblokBridge };

let bridgeModulePromise: Promise<BridgeModule> | undefined;

function importBridgeModule(): Promise<BridgeModule> {
  if (!bridgeModulePromise) {
    bridgeModulePromise = import("@storyblok/preview-bridge").catch((error: unknown) => {
      // Don't cache a failed import — allow a retry on the next call.
      bridgeModulePromise = undefined;
      throw error;
    });
  }
  return bridgeModulePromise;
}

/**
 * Starts loading the Preview Bridge module without constructing an instance.
 * Callers that need the freshest config right before constructing a bridge
 * can await this first, then call {@link loadStoryblokBridge}, whose own
 * import then resolves immediately since the module is already cached.
 *
 * A no-op outside the browser.
 */
export function preloadStoryblokBridge(): Promise<void> {
  if (!isBrowser()) return Promise.resolve();
  return importBridgeModule().then(() => undefined);
}

/**
 * Loads the Storyblok Preview Bridge and returns a new instance.
 *
 * The bridge is not a singleton — each call returns a new instance.
 * The underlying module import is deduplicated automatically by the ES
 * module cache, so the network request only happens once.
 *
 * @param config Optional configuration for the StoryblokBridge.
 * @returns A promise that resolves to a new StoryblokBridge instance.
 */
export async function loadStoryblokBridge(config?: BridgeParams): Promise<StoryblokBridge> {
  if (!isBrowser()) {
    throw new Error("Cannot load Storyblok bridge: window is undefined (server-side environment)");
  }

  const { default: StoryblokBridgeClass } = await importBridgeModule();

  return new StoryblokBridgeClass(config);
}
