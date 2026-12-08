import { beforeEach, describe, expect, it, vi } from "vitest";

const ref = <T>(value: T) => ({ value });

const mockRuntimeConfig: any = { public: { storyblok: {} } };

const { storiesGet, useStoryblokBridge } = vi.hoisted(() => ({
  storiesGet: vi.fn(async () => ({
    data: { story: { id: 1, content: { component: "page", title: "Fetched" } } },
  })),
  useStoryblokBridge: vi.fn(),
}));

vi.mock("#app", () => ({
  useAsyncData: vi.fn(async (_key: unknown, fetcher: () => Promise<unknown>) => ({
    data: ref(await fetcher()),
    pending: ref(false),
    error: ref(undefined),
    refresh: vi.fn(),
    execute: vi.fn(),
    clear: vi.fn(),
  })),
  useRuntimeConfig: () => mockRuntimeConfig,
  onNuxtReady: vi.fn((callback: () => void) => callback()),
}));

vi.mock("@storyblok/vue", () => ({
  useStoryblokClient: () => ({ stories: { get: storiesGet } }),
  useStoryblokBridge,
}));

// Fakes just enough of Vue's API for this composable's own usage (a getter-backed
// `computed`, an immediate-only `watch`, and a passthrough `toValue`) so the test
// doesn't need `vue` resolvable as a package of its own.
vi.mock("vue", () => ({
  computed: (getter: () => unknown) => ({
    get value() {
      return getter();
    },
  }),
  toValue: (value: unknown) => (typeof value === "function" ? (value as () => unknown)() : value),
  watch: (
    source: () => unknown,
    callback: (value: unknown) => void,
    options?: { immediate?: boolean },
  ) => {
    if (options?.immediate) {
      callback(source());
    }
    return () => {};
  },
}));

import { useAsyncStoryblok } from "./useAsyncStoryblok";
import { onNuxtReady, useAsyncData } from "#app";

describe("useAsyncStoryblok", () => {
  beforeEach(() => {
    mockRuntimeConfig.public.storyblok = {};
    storiesGet.mockClear();
    useStoryblokBridge.mockClear();
    vi.mocked(useAsyncData).mockClear();
    vi.mocked(onNuxtReady).mockClear();
  });

  it("fetches the story with the plugin's client and returns it", async () => {
    const { story, data } = await useAsyncStoryblok("home", {
      api: { version: "draft", resolve_relations: "article.author" },
    });

    expect(storiesGet).toHaveBeenCalledWith("home", {
      query: { version: "draft", resolve_relations: "article.author" },
      throwOnError: true,
    });
    expect(story.value).toMatchObject({ id: 1, content: { title: "Fetched" } });
    expect(data.value).toBe(story.value);
  });

  it("reads reactive api params on every fetch", async () => {
    let version: "draft" | "published" = "draft";

    await useAsyncStoryblok("home", { api: () => ({ version }) });
    version = "published";
    const fetcher = vi.mocked(useAsyncData).mock.calls[0]![1] as () => Promise<unknown>;
    await fetcher();

    expect(storiesGet).toHaveBeenLastCalledWith("home", {
      query: { version: "published" },
      throwOnError: true,
    });
  });

  it("throws a Nuxt-specific error when enableServerClient is enabled", async () => {
    mockRuntimeConfig.public.storyblok = { enableServerClient: true };

    await expect(useAsyncStoryblok("home", { api: {} })).rejects.toThrow(/#storyblok\/server/);
    expect(storiesGet).not.toHaveBeenCalled();
  });

  it("registers live updates only once the app is ready, not during setup (regression)", async () => {
    let runWhenReady: (() => void) | undefined;
    vi.mocked(onNuxtReady).mockImplementationOnce((callback: () => void) => {
      runWhenReady = callback;
    });

    await useAsyncStoryblok("home", { api: { version: "draft" } });

    // Registering during setup runs before Nuxt restores the real URL on prerendered pages,
    // so live updates must wait for onNuxtReady.
    expect(useStoryblokBridge).not.toHaveBeenCalled();

    runWhenReady?.();
    expect(useStoryblokBridge).toHaveBeenCalledTimes(1);
    expect(useStoryblokBridge.mock.calls[0]![0]).toBe(1);
  });

  it("does not register live updates when bridge is explicitly false (regression)", async () => {
    await useAsyncStoryblok("home", { api: { version: "draft" }, bridge: false });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(useStoryblokBridge).not.toHaveBeenCalled();
  });

  it("replaces the story's content with the edited content", async () => {
    const { story } = await useAsyncStoryblok("home", { api: { version: "draft" } });
    const onEdit = useStoryblokBridge.mock.calls[0]![1];

    const before = story.value;
    onEdit({ id: 1, content: { component: "page", title: "Edited" } });

    // A new object, so a Nuxt 4 shallowRef picks up the change.
    expect(story.value).not.toBe(before);
    expect(story.value).toMatchObject({ id: 1, content: { title: "Edited" } });
  });

  it("inherits resolve_relations and resolve_links from api options when bridge omits them", async () => {
    await useAsyncStoryblok("home", {
      api: {
        version: "draft",
        resolve_relations: "article.author, article.categories",
        resolve_links: "url",
      },
    });

    expect(useStoryblokBridge.mock.calls[0]![2]).toMatchObject({
      resolveRelations: ["article.author", "article.categories"],
      resolveLinks: "url",
    });
  });

  it("does not pass resolve_links: 'link' to the bridge, which doesn't accept it", async () => {
    await useAsyncStoryblok("home", { api: { version: "draft", resolve_links: "link" } });

    expect(useStoryblokBridge.mock.calls[0]![2].resolveLinks).toBeUndefined();
  });

  it("lets an explicit bridge option override the api-derived defaults", async () => {
    await useAsyncStoryblok("home", {
      api: { version: "draft", resolve_relations: "article.author" },
      bridge: { resolveRelations: ["article.editor"] },
    });

    expect(useStoryblokBridge.mock.calls[0]![2].resolveRelations).toEqual(["article.editor"]);
  });

  it("separates the slug and stringified api params in the cache key (regression)", async () => {
    await useAsyncStoryblok("home", { api: { version: "draft" } });
    const key = (vi.mocked(useAsyncData).mock.calls[0]![0] as () => string)();

    expect(key.startsWith("home::")).toBe(true);
  });
});
