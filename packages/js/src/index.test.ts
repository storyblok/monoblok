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
import type { Component } from "@storyblok/api-client";

import type { ContentApiClient, ISbStoryData, SbInitResult, SbPluginFactory } from "./index";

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

const stubFetch = (fetchMock: ReturnType<typeof respondWith>) => vi.stubGlobal("fetch", fetchMock);

const silenceWarnings = () => vi.spyOn(console, "warn").mockImplementation(() => {});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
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

  it("should pass plugins the top-level access token in apiOptions", () => {
    const plugin = vi.fn<SbPluginFactory>(() => undefined);
    storyblokInit({ accessToken: "token", bridge: false, use: [plugin] });
    expect(plugin).toHaveBeenCalledWith({ bridge: false, apiOptions: { accessToken: "token" } });
  });

  it("should not change the apiOptions it is given", () => {
    const apiOptions = { region: "us" as const };
    storyblokInit({ accessToken: "token", apiOptions, use: [() => undefined] });
    expect(apiOptions).toEqual({ region: "us" });
  });
});

describe("apiPlugin", () => {
  it("should fetch a story with an api-client instance", async () => {
    silenceWarnings();
    const fetch = respondWith({ story: { id: 1, name: "Home" }, cv: 1 });
    stubFetch(fetch);
    const { storyblokApi } = storyblokInit({ accessToken: "token", use: [apiPlugin] });

    const { data } = await storyblokApi!.stories.get("home", { query: { version: "draft" } });

    expect(data.story.name).toBe("Home");
    expect(requestedUrl(fetch).pathname).toBe("/v2/cdn/stories/home");
    expect(requestedUrl(fetch).searchParams.get("token")).toBe("token");
  });

  it("should throw a ClientError on a failed request", async () => {
    silenceWarnings();
    stubFetch(respondWith({ error: "Not found" }, 404));
    const { storyblokApi } = storyblokInit({ accessToken: "token", use: [apiPlugin] });

    await expect(storyblokApi!.stories.get("missing")).rejects.toBeInstanceOf(ClientError);
  });

  it("should inline resolved relations", async () => {
    silenceWarnings();
    const author = {
      uuid: "author-uuid",
      name: "Ada",
      content: { _uid: "b", component: "author" },
    };
    const article = { id: 1, content: { _uid: "a", component: "article", author: "author-uuid" } };
    stubFetch(respondWith({ story: article, rels: [author], cv: 1 }));
    const { storyblokApi } = storyblokInit({ accessToken: "token", use: [apiPlugin] });

    const { data } = await storyblokApi!.stories.get("article", {
      query: { version: "draft", resolve_relations: "article.author" },
    });

    expect(data.story.content).toMatchObject({ author: { name: "Ada" } });
  });

  it("should not cache responses, as storyblok-js-client did", async () => {
    silenceWarnings();
    const fetch = respondWith({ story: { id: 1 }, cv: 1 });
    stubFetch(fetch);
    const { storyblokApi } = storyblokInit({ accessToken: "token", use: [apiPlugin] });

    await storyblokApi!.stories.get("home", { query: { cv: 1 } });
    await storyblokApi!.stories.get("home", { query: { cv: 1 } });

    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("should use accessToken and region of apiOptions", async () => {
    silenceWarnings();
    const fetch = respondWith({ story: { id: 1 }, cv: 1 });
    stubFetch(fetch);
    const { storyblokApi } = storyblokInit({
      accessToken: "top-level",
      use: [apiPlugin],
      apiOptions: { accessToken: "legacy", region: "us" },
    });

    await storyblokApi!.stories.get("home", { query: { version: "draft" } });

    expect(requestedUrl(fetch).hostname).toBe("api-us.storyblok.com");
    expect(requestedUrl(fetch).searchParams.get("token")).toBe("legacy");
  });

  it("should warn that it is deprecated", () => {
    const warn = silenceWarnings();
    storyblokInit({ accessToken: "token", use: [apiPlugin] });
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("createApiClient"));
    expect(warn).toHaveBeenCalledWith(expect.not.stringContaining("ignored"));
  });

  it("should name the apiOptions it ignores", () => {
    const warn = silenceWarnings();
    storyblokInit({
      use: [apiPlugin],
      apiOptions: { accessToken: "token", region: "us", cache: { type: "memory" }, https: false },
    });
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("These `apiOptions` are ignored: `cache`, `https`."),
    );
  });

  it("should work when called directly", () => {
    silenceWarnings();
    expect(apiPlugin({ accessToken: "token" })?.storyblokApi).toBeDefined();
  });

  it("should log an error and return no client without an access token", () => {
    const warn = silenceWarnings();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(storyblokInit({ use: [apiPlugin] }).storyblokApi).toBeUndefined();
    expect(error).toHaveBeenCalledWith(expect.stringContaining("access token"));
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

  it("should trim the relations of a comma-separated list", () => {
    useStoryblokBridge(42, vi.fn(), { resolveRelations: "article.author, article.tags," });

    expect(onStoryblokEditorEvent).toHaveBeenCalledWith(expect.any(Function), {
      resolveRelations: ["article.author", "article.tags"],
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

  it("should type the client apiPlugin creates", () => {
    expectTypeOf<SbInitResult["storyblokApi"]>().toEqualTypeOf<
      ContentApiClient<Component, Record<never, never>, true, true, true> | undefined
    >();
  });
});
