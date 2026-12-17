import { beforeEach, describe, expect, it, vi } from "vitest";

const ref = <T>(value: T) => ({ value });

const mockRuntimeConfig: any = { public: { storyblok: {} } };

const { ClientError, scope, stopBridge, storiesGet, useStoryblokBridge } = vi.hoisted(() => ({
  // Same shape as the `ClientError` of `@storyblok/api-client`.
  ClientError: class extends Error {
    constructor(
      message: string,
      public response: { status: number; statusText: string },
    ) {
      super(message);
    }
  },
  scope: {
    disposers: [] as (() => void)[],
    /** Re-runs the active watchers, as Vue does when their source changes. */
    watchers: new Set<() => void>(),
  },
  stopBridge: vi.fn(),
  storiesGet: vi.fn(async () => ({
    data: { story: { id: 1, content: { component: "page", title: "Fetched" } } },
  })),
  useStoryblokBridge: vi.fn(),
}));

const unmount = () => {
  for (const dispose of scope.disposers) {
    dispose();
  }
};

const runWatchers = () => {
  for (const run of scope.watchers) {
    run();
  }
};

vi.mock("#app", () => ({
  useAsyncData: vi.fn(async (_key: unknown, fetcher: () => Promise<unknown>) => ({
    data: ref(await fetcher()),
    pending: ref(false),
    error: ref(undefined),
    refresh: vi.fn(),
    execute: vi.fn(),
    clear: vi.fn(),
  })),
  createError: (input: { statusCode: number; message: string }) =>
    Object.assign(new Error(input.message), input),
  useRuntimeConfig: () => mockRuntimeConfig,
  onNuxtReady: vi.fn((callback: () => void) => callback()),
}));

vi.mock("@storyblok/vue", () => ({
  ClientError,
  useStoryblokClient: () => ({ stories: { get: storiesGet } }),
  useStoryblokBridge,
}));

// Fakes just enough of Vue's API for this composable's own usage (a getter-backed
// `computed`, a manually triggered `watch`, scope disposal, and `toValue`) so the test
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
    const run = () => callback(source());
    scope.watchers.add(run);
    if (options?.immediate) {
      run();
    }
    return () => scope.watchers.delete(run);
  },
  onScopeDispose: (dispose: () => void) => scope.disposers.push(dispose),
}));

import { useAsyncStoryblok } from "./useAsyncStoryblok";
import type { UseAsyncStoryblokQuery } from "./useAsyncStoryblok";
import { onNuxtReady, useAsyncData } from "#app";
import type { StoryblokResolveLinks } from "@storyblok/vue";

describe("useAsyncStoryblok", () => {
  beforeEach(() => {
    mockRuntimeConfig.public.storyblok = {};
    storiesGet.mockClear();
    useStoryblokBridge.mockReset().mockReturnValue(stopBridge);
    stopBridge.mockClear();
    scope.disposers = [];
    scope.watchers.clear();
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

  it("reads a reactive slug for the cache key and on every fetch", async () => {
    let slug = "home";

    await useAsyncStoryblok(() => slug, { api: {} });
    const [key, fetcher] = vi.mocked(useAsyncData).mock.calls[0]! as unknown as [
      () => string,
      () => Promise<unknown>,
    ];
    expect(key()).toBe("home::{}");
    expect(storiesGet).toHaveBeenLastCalledWith("home", expect.anything());

    slug = "about";
    // Nuxt fetches again when the key changes.
    expect(key()).toBe("about::{}");
    await fetcher();
    expect(storiesGet).toHaveBeenLastCalledWith("about", expect.anything());
  });

  it("throws a Nuxt-specific error when enableServerClient is enabled", async () => {
    mockRuntimeConfig.public.storyblok = { enableServerClient: true };

    await expect(useAsyncStoryblok("home", { api: {} })).rejects.toThrow(/#storyblok\/server/);
    expect(storiesGet).not.toHaveBeenCalled();
  });

  it.each([{ enableSudoMode: true }, { usePlugin: false }])(
    "fetches with the user's own client when enableServerClient is combined with %o",
    async (options) => {
      mockRuntimeConfig.public.storyblok = { enableServerClient: true, ...options };

      const { story } = await useAsyncStoryblok("home", { api: {} });

      expect(story.value).toMatchObject({ id: 1 });
    },
  );

  it("keeps the API's status code on errors, so a missing story is a 404 (regression)", async () => {
    const error = new ClientError("Not Found", { status: 404, statusText: "Not Found" });
    storiesGet.mockRejectedValueOnce(error);

    await expect(useAsyncStoryblok("missing", { api: {} })).rejects.toMatchObject({
      statusCode: 404,
      statusMessage: "Not Found",
      cause: error,
    });
  });

  it("reports a ClientError without an HTTP answer as a 500", async () => {
    storiesGet.mockRejectedValueOnce(new ClientError("Failed", { status: 0, statusText: "" }));

    await expect(useAsyncStoryblok("home", { api: {} })).rejects.toMatchObject({ statusCode: 500 });
  });

  it("passes other errors through unchanged", async () => {
    const error = new Error("timeout");
    storiesGet.mockRejectedValueOnce(error);

    await expect(useAsyncStoryblok("home", { api: {} })).rejects.toBe(error);
  });

  it("accepts resolve_relations as an array, as in version 11 (regression)", async () => {
    await useAsyncStoryblok("home", {
      api: { version: "draft", resolve_relations: ["article.author", "article.categories"] },
    });

    expect(storiesGet).toHaveBeenCalledWith("home", {
      query: { version: "draft", resolve_relations: "article.author,article.categories" },
      throwOnError: true,
    });
    expect(useStoryblokBridge.mock.calls[0]![2].resolveRelations).toEqual([
      "article.author",
      "article.categories",
    ]);
  });

  it("stops live updates when the component unmounts (regression)", async () => {
    await useAsyncStoryblok("home", { api: {} });
    expect(stopBridge).not.toHaveBeenCalled();

    unmount();

    expect(stopBridge).toHaveBeenCalledTimes(1);
    expect(scope.watchers.size).toBe(0);
  });

  it("stops the previous subscription when the story changes", async () => {
    const { data } = await useAsyncStoryblok("home", { api: {} });

    data.value = { ...data.value!, id: 2 };
    runWatchers();

    expect(stopBridge).toHaveBeenCalledTimes(1);
    expect(useStoryblokBridge.mock.calls.map(([id]) => id)).toEqual([1, 2]);
  });

  it("resolves the current relations in live updates when the story changes", async () => {
    let resolve_relations = "article.author";
    const { data } = await useAsyncStoryblok("home", { api: () => ({ resolve_relations }) });

    resolve_relations = "page.featured";
    data.value = { ...data.value!, id: 2 };
    runWatchers();

    expect(useStoryblokBridge.mock.calls.map(([, , options]) => options.resolveRelations)).toEqual([
      ["article.author"],
      ["page.featured"],
    ]);
  });

  it("registers again when the relations or links change for the same story (regression)", async () => {
    let api: UseAsyncStoryblokQuery<string, StoryblokResolveLinks> = {
      resolve_relations: "article.author",
    };
    await useAsyncStoryblok("home", { api: () => api });

    api = { resolve_relations: "article.categories" };
    runWatchers();
    api = { resolve_relations: "article.categories", resolve_links: "url" };
    runWatchers();

    expect(
      useStoryblokBridge.mock.calls.map(([id, , options]) => [
        id,
        options.resolveRelations,
        options.resolveLinks,
      ]),
    ).toEqual([
      [1, ["article.author"], undefined],
      [1, ["article.categories"], undefined],
      [1, ["article.categories"], "url"],
    ]);
    expect(stopBridge).toHaveBeenCalledTimes(2);
  });

  it("keeps the subscription when an edit or the query leaves its settings unchanged", async () => {
    let api: UseAsyncStoryblokQuery<string> = { resolve_relations: "article.author" };
    const { data } = await useAsyncStoryblok("home", {
      api: () => api,
      bridge: { resolveRelations: ["article.editor"] },
    });

    data.value = { ...data.value!, content: { ...data.value!.content } };
    runWatchers();
    // The explicit `bridge` option still wins, so nothing changes for the live preview.
    api = { version: "draft", resolve_relations: "article.categories" };
    runWatchers();

    expect(useStoryblokBridge).toHaveBeenCalledTimes(1);
    expect(stopBridge).not.toHaveBeenCalled();
  });

  it("registers once when the story changes back before the app is ready (regression)", async () => {
    const readyCallbacks: (() => void)[] = [];
    const queue = (callback: () => void) => {
      readyCallbacks.push(callback);
    };
    vi.mocked(onNuxtReady)
      .mockImplementationOnce(queue)
      .mockImplementationOnce(queue)
      .mockImplementationOnce(queue);
    const { data } = await useAsyncStoryblok("home", { api: {} });
    const story = data.value!;

    data.value = { ...story, id: 2 };
    runWatchers();
    data.value = story;
    runWatchers();
    for (const callback of readyCallbacks) {
      callback();
    }

    expect(readyCallbacks).toHaveLength(3);
    expect(useStoryblokBridge.mock.calls.map(([id]) => id)).toEqual([1]);
  });

  it("does not register live updates if the component unmounts before the app is ready", async () => {
    let runWhenReady: (() => void) | undefined;
    vi.mocked(onNuxtReady).mockImplementationOnce((callback: () => void) => {
      runWhenReady = callback;
    });
    await useAsyncStoryblok("home", { api: {} });

    unmount();
    runWhenReady?.();

    expect(useStoryblokBridge).not.toHaveBeenCalled();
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
