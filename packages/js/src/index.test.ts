import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";

import * as sdk from "./index";
import {
  apiPlugin,
  ClientError,
  renderRichText,
  storyblokEditable,
  storyblokInit,
  useStoryblokBridge,
} from "./index";
import type { ISbStoryData, SbPluginFactory } from "./index";

const { onStoryblokEditorEvent, stopListening } = vi.hoisted(() => {
  const stopListening = vi.fn();
  return {
    stopListening,
    onStoryblokEditorEvent: vi.fn(
      (_callback: (story: unknown) => void, _options?: unknown) => stopListening,
    ),
  };
});

// The e2e tests cover the real Preview Bridge.
vi.mock("@storyblok/live-preview", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@storyblok/live-preview")>()),
  onStoryblokEditorEvent,
}));

const openPage = (storyId?: number) =>
  window.history.replaceState(
    {},
    "",
    storyId === undefined
      ? "/"
      : `/?_storyblok=${storyId}&_storyblok_c=page&_storyblok_tk[space_id]=1`,
  );

const respondWith = (body: unknown, status = 200) =>
  vi.fn<typeof fetch>(
    async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
  );

const requestedUrl = (fetchMock: ReturnType<typeof respondWith>): URL => {
  const input = fetchMock.mock.calls[0][0];
  return new URL(input instanceof Request ? input.url : input);
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("storyblokInit", () => {
  it("should return no client without apiPlugin", () => {
    expect(storyblokInit({ accessToken: "token" })).toEqual({});
  });

  it("should merge the results of every plugin", () => {
    const one: SbPluginFactory = () => ({ one: 1 });
    const two: SbPluginFactory = () => ({ two: 2 });
    expect(storyblokInit({ use: [one, two] })).toEqual({ one: 1, two: 2 });
  });

  it("should fetch a story with an api-client instance", async () => {
    const fetch = respondWith({ story: { id: 1, name: "Home" }, cv: 1 });
    const { storyblokApi } = storyblokInit({
      accessToken: "token",
      use: [apiPlugin],
      clientOptions: { fetch },
    });

    const { data } = await storyblokApi!.stories.get("home", { query: { version: "draft" } });

    expect(data.story.name).toBe("Home");
    expect(requestedUrl(fetch).pathname).toBe("/v2/cdn/stories/home");
    expect(requestedUrl(fetch).searchParams.get("token")).toBe("token");
  });

  it("should throw a ClientError on a failed request by default", async () => {
    const { storyblokApi } = storyblokInit({
      accessToken: "token",
      use: [apiPlugin],
      clientOptions: { fetch: respondWith({ error: "Not found" }, 404) },
    });

    await expect(storyblokApi!.stories.get("missing")).rejects.toBeInstanceOf(ClientError);
  });

  it("should return the error with clientOptions.throwOnError: false", async () => {
    const { storyblokApi } = storyblokInit({
      accessToken: "token",
      use: [apiPlugin],
      clientOptions: { fetch: respondWith({ error: "Not found" }, 404), throwOnError: false },
    });

    const result = await storyblokApi!.stories.get("missing");

    expect(result.error).toBeInstanceOf(ClientError);
    expectTypeOf(result.error).toEqualTypeOf<ClientError | undefined>();
  });

  it("should inline resolved relations by default", async () => {
    const author = {
      uuid: "author-uuid",
      name: "Ada",
      content: { _uid: "b", component: "author" },
    };
    const article = { id: 1, content: { _uid: "a", component: "article", author: "author-uuid" } };
    const { storyblokApi } = storyblokInit({
      accessToken: "token",
      use: [apiPlugin],
      clientOptions: { fetch: respondWith({ story: article, rels: [author], cv: 1 }) },
    });

    const { data } = await storyblokApi!.stories.get("article", {
      query: { version: "draft", resolve_relations: "article.author" },
    });

    expect(data.story.content).toMatchObject({ author: { name: "Ada" } });
  });

  it("should log an error and return no client without an access token", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(storyblokInit({ use: [apiPlugin] }).storyblokApi).toBeUndefined();
    expect(error).toHaveBeenCalledWith(expect.stringContaining("access token"));
  });

  it("should keep accessToken and region of the deprecated apiOptions and name the rest", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetch = respondWith({ story: { id: 1 }, cv: 1 });
    const { storyblokApi } = storyblokInit({
      use: [apiPlugin],
      apiOptions: { accessToken: "legacy", region: "us", cache: { type: "memory" } },
      clientOptions: { fetch },
    });

    await storyblokApi!.stories.get("home", { query: { version: "draft" } });

    expect(requestedUrl(fetch).hostname).toBe("api-us.storyblok.com");
    expect(requestedUrl(fetch).searchParams.get("token")).toBe("legacy");
    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Ignored: `cache`."));
  });

  it("should not warn without apiOptions", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    storyblokInit({ accessToken: "token", use: [apiPlugin] });
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("useStoryblokBridge", () => {
  const sendStory = (story: unknown) => onStoryblokEditorEvent.mock.calls[0][0](story);

  beforeEach(() => {
    onStoryblokEditorEvent.mockClear();
    openPage(42);
  });

  afterEach(() => {
    storyblokInit();
    openPage();
  });

  it("should call back with the edited story", () => {
    const callback = vi.fn();
    useStoryblokBridge(42, callback);

    const story = { id: 42, content: { component: "page" } };
    sendStory(story);

    expect(callback).toHaveBeenCalledExactlyOnceWith(story);
  });

  it("should ignore other stories and events without content", () => {
    const callback = vi.fn();
    useStoryblokBridge(42, callback);

    sendStory({ id: 7, content: {} });
    sendStory({ id: 42 });

    expect(callback).not.toHaveBeenCalled();
  });

  it("should return the function that stops listening", () => {
    expect(useStoryblokBridge(42, vi.fn())).toBe(stopListening);
  });

  it("should pass the bridge options on", () => {
    useStoryblokBridge(42, vi.fn(), {
      resolveRelations: "article.author,article.tags",
      resolveLinks: "link",
    });

    expect(onStoryblokEditorEvent).toHaveBeenCalledWith(expect.any(Function), {
      resolveRelations: ["article.author", "article.tags"],
      resolveLinks: "link",
    });
  });

  it.each([
    ["another story is edited", () => openPage(7)],
    ["the page is not in the Visual Editor", () => openPage()],
    ["storyblokInit got bridge: false", () => void storyblokInit({ bridge: false })],
  ])("should not listen when %s", (_case, arrange) => {
    arrange();
    useStoryblokBridge(42, vi.fn());
    expect(onStoryblokEditorEvent).not.toHaveBeenCalled();
  });
});

describe("exports", () => {
  it("should set no window globals", () => {
    openPage(42);
    storyblokInit({ accessToken: "token" });
    expect(window).not.toHaveProperty("StoryblokBridge");
    expect(window).not.toHaveProperty("storyblokRegisterEvent");
    openPage();
  });

  it("should list the public API", () => {
    expect(Object.keys(sdk).sort()).toMatchInlineSnapshot(`
      [
        "ClientError",
        "apiPlugin",
        "buildStoryblokImage",
        "createApiClient",
        "editableField",
        "onStoryblokEditorEvent",
        "registerStoryblokBridge",
        "renderRichText",
        "splitTableRows",
        "storyblokEditable",
        "storyblokInit",
        "useStoryblokBridge",
      ]
    `);
  });

  it("should return the Visual Editor attributes of a block", () => {
    const block = { _editable: '<!--#storyblok#{"id":"1","uid":"abc"}-->' };
    expect(storyblokEditable(block)).toEqual({
      "data-blok-c": '{"id":"1","uid":"abc"}',
      "data-blok-uid": "1-abc",
    });
    expect(storyblokEditable({})).toEqual({});
  });

  it("should render rich text", () => {
    expect(
      renderRichText({
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }],
      }),
    ).toBe("<p>Hello</p>");
  });

  it("should keep the ISbStoryData type that the CLI's generated files import", () => {
    expectTypeOf<ISbStoryData<{ title: string }>["content"]>().toEqualTypeOf<{ title: string }>();
  });
});
