/**
 * Type-level regression guards, checked by `pnpm test:types`.
 *
 * These are compile-time only; nothing here is bundled into `dist`.
 */
import type { StoryblokStory } from "@storyblok/vue";
import type { ComputedRef, Ref } from "vue";
import type { StoryblokApiOptions, StoryblokClientOptions } from "./types";
import type {
  useAsyncStoryblok,
  UseAsyncStoryblokOptions,
  UseAsyncStoryblokResult,
} from "./runtime/composables/useAsyncStoryblok";

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assertType = <T extends true>(_value?: T): void => {};

declare const fetchStory: typeof useAsyncStoryblok;

/** `bridge` is optional: live updates stay on by default. */
export const bridgeIsOptional: UseAsyncStoryblokOptions = {
  api: { version: "draft" },
};

/** Passing `bridge` explicitly keeps working, with `LivePreviewOptions`. */
export const bridgeIsAccepted: UseAsyncStoryblokOptions<"popular-articles.articles"> = {
  api: { version: "draft", resolve_relations: "popular-articles.articles" },
  bridge: { resolveRelations: ["popular-articles.articles"], resolveLinks: "url" },
};

/** `bridge: false` turns live updates off. */
export const bridgeCanBeDisabled: UseAsyncStoryblokOptions = {
  api: { version: "draft" },
  bridge: false,
};

/** `api` stays required. */
// @ts-expect-error -- `api` is required
export const apiIsRequired: UseAsyncStoryblokOptions = {};

/** `resolve_relations` and `resolve_links` type the story, as `client.stories.get` does. */
export const typedByQuery = async (): Promise<void> => {
  const { story } = await fetchStory("home", {
    api: { version: "draft", resolve_relations: "article.author", resolve_links: "url" },
  });
  assertType<Equal<typeof story.value, StoryblokStory<"article.author", "url"> | undefined>>();
};

/** An array of relations types the story like the comma-separated string. */
export const typedByRelationsArray = async (): Promise<void> => {
  const { story } = await fetchStory("home", {
    api: { resolve_relations: ["article.author", "article.categories"] },
  });
  assertType<
    Equal<typeof story.value, StoryblokStory<"article.author" | "article.categories"> | undefined>
  >();
};

/** The slug can be a string, a ref, a computed or a getter. */
export const reactiveSlug = async (
  slugRef: Ref<string>,
  slugComputed: ComputedRef<string>,
): Promise<void> => {
  await fetchStory(slugRef, { api: {} });
  await fetchStory(slugComputed, { api: {} });
  const { story } = await fetchStory(() => slugRef.value, {
    api: { resolve_relations: "article.author" },
  });
  assertType<Equal<typeof story.value, StoryblokStory<"article.author"> | undefined>>();
};

/** Without `resolve_relations` and `resolve_links`, the story is the plain story type. */
declare const untypedResult: UseAsyncStoryblokResult;
export const untypedByDefault: StoryblokStory | undefined = untypedResult.story.value;

/** `clientOptions` accepts the serializable client options. */
export const serializableClientOptions: StoryblokClientOptions = {
  accessToken: "token",
  region: "us",
  inlineRelations: false,
  rateLimit: { requestsPerSecond: 10 },
  retry: { limit: 3, jitter: true },
  cache: { strategy: "swr", ttlMs: 30_000, flush: "manual" },
};

/** `clientOptions` rejects functions, which don't survive the runtime config. */
export const functionClientOptions: StoryblokClientOptions = {
  // @ts-expect-error -- a custom strategy handler is a function
  cache: { strategy: async () => ({ data: undefined }) },
  // @ts-expect-error -- `shouldRetry` is a function
  retry: { shouldRetry: () => true },
  // @ts-expect-error -- `onRateLimitChange` is a function
  rateLimit: { onRateLimitChange: () => {} },
};

/** `clientOptions` rejects a custom limiter, which is made of functions. */
export const customLimiterClientOptions: StoryblokClientOptions = {
  // @ts-expect-error -- a custom limiter has function members
  rateLimit: { limiter: { acquire: async () => {} } },
};

/** `cache: false` turns the client's cache off. */
export const cacheOffClientOptions: StoryblokClientOptions = { cache: false };

/** `rateLimit` still accepts a fixed rate, `false` and the serializable settings. */
export const serializableRateLimits: StoryblokClientOptions["rateLimit"][] = [
  10,
  false,
  { requestsPerSecond: 10, adaptToServerHeaders: false, cacheAware: false },
  { adaptive: { decreaseFactor: 0.5 } },
];

/** The deprecated `apiOptions` still accept a version 11 config, so upgrading doesn't fail type checks. */
export const legacyApiOptions: StoryblokApiOptions = {
  accessToken: "token",
  region: "us",
  endpoint: "https://api-us.storyblok.com/v2",
  timeout: 10,
  cache: { type: "memory", clear: "auto" },
  version: "draft",
};
