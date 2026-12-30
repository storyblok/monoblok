import { version } from "../package.json";

const SDK_AGENT = Symbol.for("@storyblok/sdk");

/**
 * Leaves the SDK's name for `@storyblok/api-client`, which sends it as `SB-Agent`. The first SDK
 * wins, so one that wraps another registers before it calls the inner one.
 *
 * Call it from a function that apps already use. This package has no side effects, so bundlers
 * may drop code that only runs on import.
 */
export function registerSdkAgent(): void {
  if (!Reflect.has(globalThis, SDK_AGENT)) {
    Reflect.set(globalThis, SDK_AGENT, { name: "SB-REACT", version });
  }
}
