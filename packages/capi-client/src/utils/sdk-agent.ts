import { version } from "../../package.json";

export type SdkAgent = { name: string; version: string };

/**
 * Where a framework SDK leaves its name for the client. A global, because the app creates the
 * client itself, so neither package imports the other. Every SDK repeats this key.
 */
const SDK_AGENT = Symbol.for("@storyblok/sdk");

const CLIENT_AGENT: SdkAgent = { name: "SB-API-CLIENT", version };

const isSdkAgent = (value: unknown): value is SdkAgent =>
  typeof value === "object" &&
  value !== null &&
  "name" in value &&
  typeof value.name === "string" &&
  "version" in value &&
  typeof value.version === "string";

const readSdkAgent = (): SdkAgent => {
  const agent: unknown = Reflect.get(globalThis, SDK_AGENT);
  return isSdkAgent(agent) ? agent : CLIENT_AGENT;
};

// The same check as `isInEditor()` in `@storyblok/live-preview`, which this package doesn't
// depend on, so that apps without live preview don't install the Preview Bridge.
const EDITOR_PARAMS = ["_storyblok", "_storyblok_c", "_storyblok_tk[space_id]"];

/**
 * Custom headers make browsers send a CORS preflight before each request, so visitors of a site
 * must never get them. Servers have no preflight, and in the Visual Editor only editors wait for it.
 */
export const canSendSdkAgent = (): boolean => {
  // Not `window`: web workers have none, but they send preflights too.
  if (typeof location === "undefined") {
    return true;
  }
  if (typeof window === "undefined" || window.parent === window) {
    return false;
  }
  const params = new URLSearchParams(location.search);
  return EDITOR_PARAMS.every((param) => params.has(param));
};

/** Adds the name of the SDK in use, unless the app sets its own `SB-Agent`. */
export const setSdkAgent = (headers: Headers): void => {
  if (headers.has("SB-Agent")) {
    return;
  }
  const agent = readSdkAgent();
  headers.set("SB-Agent", agent.name);
  headers.set("SB-Agent-Version", agent.version);
};
