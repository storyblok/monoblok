import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import type { Component } from "@storyblok/api-client";

import * as sdk from "./index";
import { renderRichText, storyblokEditable, useStoryblokBridge } from "./index";
import type { ContentApiClient, ISbStoryData } from "./index";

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

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useStoryblokBridge", () => {
  const sendStory = (story: unknown) => onStoryblokEditorEvent.mock.calls[0][0](story);

  beforeEach(() => {
    onStoryblokEditorEvent.mockClear();
    openPage(42);
  });

  afterEach(() => {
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
    const options = { resolveRelations: ["article.author"], preventClicks: true };
    useStoryblokBridge(42, vi.fn(), options);

    expect(onStoryblokEditorEvent).toHaveBeenCalledWith(expect.any(Function), options);
  });

  it.each([
    ["another story is edited", () => openPage(7)],
    ["the page is not in the Visual Editor", () => openPage()],
  ])("should not listen when %s", (_case, arrange) => {
    arrange();
    useStoryblokBridge(42, vi.fn());
    expect(onStoryblokEditorEvent).not.toHaveBeenCalled();
  });
});

describe("exports", () => {
  it("should set no window globals", () => {
    openPage(42);
    useStoryblokBridge(42, vi.fn());
    expect(window).not.toHaveProperty("StoryblokBridge");
    expect(window).not.toHaveProperty("storyblokRegisterEvent");
    openPage();
  });

  it("should list the public API", () => {
    expect(Object.keys(sdk).sort()).toMatchInlineSnapshot(`
      [
        "ClientError",
        "buildStoryblokImage",
        "createApiClient",
        "editableField",
        "onStoryblokEditorEvent",
        "registerStoryblokBridge",
        "renderRichText",
        "splitTableRows",
        "storyblokEditable",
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

  it("should accept the stories the client returns as ISbStoryData", () => {
    type FetchedStory<TGet extends (...args: never[]) => Promise<{ data?: { story: unknown } }>> =
      NonNullable<Awaited<ReturnType<TGet>>["data"]>["story"];
    type InliningClient = ContentApiClient<Component, Record<never, never>, true, true, true>;

    expectTypeOf<FetchedStory<ContentApiClient["stories"]["get"]>>().toExtend<ISbStoryData>();
    expectTypeOf<FetchedStory<InliningClient["stories"]["get"]>>().toExtend<ISbStoryData>();
  });
});
