import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, defineComponent, h, nextTick, Suspense } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import { createApiClient } from "@storyblok/api-client";
import type { LivePreviewStory } from "@storyblok/live-preview";

import { StoryblokVue, useStoryblok, useStoryblokBridge } from "../index";
import type { StoryblokVueOptions } from "../types";

const editor = vi.hoisted(() => ({
  callback: undefined as ((story: LivePreviewStory) => void) | undefined,
  options: undefined as unknown,
  stop: vi.fn(),
}));

vi.mock("@storyblok/live-preview", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@storyblok/live-preview")>()),
  isInEditor: () => true,
  onStoryblokEditorEvent: (callback: (story: LivePreviewStory) => void, options: unknown) => {
    editor.callback = callback;
    editor.options = options;
    return editor.stop;
  },
}));

const STORY = { id: 1, slug: "home", content: { _uid: "a", component: "page", title: "Old" } };

describe("useStoryblok", () => {
  beforeEach(() => {
    window.history.replaceState({}, "", `/?_storyblok=${STORY.id}`);
    editor.callback = undefined;
    editor.options = undefined;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState({}, "", "/");
  });

  const mountStory = async (
    query: Parameters<typeof useStoryblok>[1] = {},
    pluginOptions: Omit<StoryblokVueOptions, "client"> = {},
  ) => {
    const client = createApiClient({ accessToken: "token" });
    // @ts-expect-error -- useStoryblok only reads `data.story`
    vi.spyOn(client.stories, "get").mockResolvedValue({ data: { story: STORY } });
    let title: unknown;
    const Story = defineComponent(async () => {
      const story = await useStoryblok("home", query);
      return () => {
        title = story.value.content.title;
        return h("div");
      };
    });
    const wrapper = mount(() => h(Suspense, null, { default: () => h(Story) }), {
      global: { plugins: [[StoryblokVue, { ...pluginOptions, client }]] },
    });
    await flushPromises();
    return { client, wrapper, title: () => title };
  };

  it("should update the story's content when the Visual Editor sends a change", async () => {
    const { title } = await mountStory();
    expect(title()).toBe("Old");

    editor.callback?.({ id: STORY.id, content: { ...STORY.content, title: "New" } });
    await nextTick();

    expect(title()).toBe("New");
  });

  it("should pass resolve_relations and resolve_links on to the live preview", async () => {
    await mountStory({ resolve_relations: "teaser.related,page.author", resolve_links: "url" });

    expect(editor.options).toMatchObject({
      resolveRelations: ["teaser.related", "page.author"],
      resolveLinks: "url",
    });
  });

  it("should accept resolve_relations as an array, as in version 11", async () => {
    const { client } = await mountStory({ resolve_relations: ["teaser.related", "page.author"] });

    expect(client.stories.get).toHaveBeenCalledWith(
      "home",
      expect.objectContaining({
        query: expect.objectContaining({ resolve_relations: "teaser.related,page.author" }),
      }),
    );
    expect(editor.options).toMatchObject({ resolveRelations: ["teaser.related", "page.author"] });
  });

  it("should stop listening when the component unmounts", async () => {
    const { wrapper } = await mountStory();

    wrapper.unmount();

    expect(editor.stop).toHaveBeenCalled();
  });

  it("should fetch the story without listening for Visual Editor changes when bridge is false", async () => {
    const { title } = await mountStory({}, { bridge: false });

    expect(title()).toBe("Old");
    expect(editor.callback).toBeUndefined();
  });

  // The `bridge` setting is shared by every app on the page, and the plugin
  // installed last decides it. This test documents that behavior.
  it("should apply the bridge setting of the plugin installed last to every app", async () => {
    await mountStory();
    editor.callback = undefined;

    createApp(() => null).use(StoryblokVue, { bridge: false });
    useStoryblokBridge(STORY.id, () => {});
    expect(editor.callback).toBeUndefined();

    createApp(() => null).use(StoryblokVue);
    useStoryblokBridge(STORY.id, () => {});
    expect(editor.callback).toBeDefined();
  });
});
