import { afterEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import { defineComponent, h, Suspense, withDirectives, resolveDirective } from "vue";
import { flushPromises, mount } from "@vue/test-utils";

import { createApiClient } from "@storyblok/api-client";

import { StoryblokVue, useStoryblok, useStoryblokClient } from "../index";
import type { StoryblokVueOptions } from "../types";

const ACCESS_TOKEN = "OurklwV5XsDJTIE1NJaD2wtt";

/** Mounts a component that calls `useStoryblokClient()` in its setup. */
const useClientIn = (options: StoryblokVueOptions) => {
  let result: { client?: unknown; error?: unknown } = {};
  const Probe = defineComponent(() => {
    try {
      result = { client: useStoryblokClient() };
    } catch (error) {
      result = { error };
    }
    return () => h("div");
  });
  mount(Probe, { global: { plugins: [[StoryblokVue, options]] } });
  return result;
};

describe("StoryblokVue", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("v-editable", () => {
    const renderEditable = (block: Record<string, unknown>) => {
      const Editable = defineComponent(() => {
        const editable = resolveDirective("editable")!;
        return () => withDirectives(h("div", { "data-test": "editable" }), [[editable, block]]);
      });
      return mount(Editable, { global: { plugins: [StoryblokVue] } }).find("[data-test=editable]");
    };

    it("should add the editable attributes and outline class", () => {
      const el = renderEditable({
        _editable: `<!--#storyblok#{ "id": 12345, "uid": "fc34-uad1"}-->`,
      });

      expect(el.attributes("data-blok-c")).toBe('{"id":12345,"uid":"fc34-uad1"}');
      expect(el.attributes("data-blok-uid")).toBe("12345-fc34-uad1");
      expect(el.classes()).toContain("storyblok__outline");
    });

    it("should add nothing to a block without _editable data", () => {
      const el = renderEditable({});

      expect(el.attributes("data-blok-c")).toBeUndefined();
      expect(el.attributes("data-blok-uid")).toBeUndefined();
      expect(el.classes()).not.toContain("storyblok__outline");
    });
  });

  describe("useStoryblokClient", () => {
    it("should return the client passed to the plugin", () => {
      const client = createApiClient({ accessToken: ACCESS_TOKEN });

      expect(useClientIn({ client }).client).toBe(client);
    });

    it("should return the same client after `.withTypes()`", () => {
      const client = createApiClient({ accessToken: ACCESS_TOKEN }).withTypes<{ blocks: never }>();

      expect(useClientIn({ client }).client).toBe(client);
    });

    it("should throw when the plugin has no client", () => {
      expect(useClientIn({}).error).toMatchObject({
        message: expect.stringContaining("useStoryblokClient() found no client"),
      });
    });

    it("should throw when called outside a component's setup", () => {
      expect(() => useStoryblokClient()).toThrow(
        "useStoryblokClient() can only be called in a component's setup",
      );
    });
  });

  describe("useStoryblok", () => {
    const loadStory = async (options: StoryblokVueOptions, { slug = "home" } = {}) => {
      let story: Awaited<ReturnType<typeof useStoryblok>> | undefined;
      let error: unknown;
      const Story = defineComponent(async () => {
        try {
          story = await useStoryblok(slug, { version: "draft" });
        } catch (caught) {
          error = caught;
        }
        return () => h("div");
      });

      mount(() => h(Suspense, null, { default: () => h(Story) }), {
        global: { plugins: [[StoryblokVue, options]] },
      });
      await flushPromises();
      return { story, error };
    };

    it("should fetch the story with the plugin's client", async () => {
      const client = createApiClient({ accessToken: ACCESS_TOKEN });
      const get: MockInstance = vi
        .spyOn(client.stories, "get")
        // @ts-expect-error -- useStoryblok only reads `data.story`
        .mockResolvedValue({ data: { story: { id: 1, slug: "home", content: {} } } });

      const { story } = await loadStory({ client });

      expect(get).toHaveBeenCalledWith("home", {
        query: { version: "draft" },
        throwOnError: true,
      });
      expect(story?.value).toMatchObject({ id: 1, slug: "home" });
    });

    it("should throw when the plugin has no client", async () => {
      const { story, error } = await loadStory({});

      expect(story).toBeUndefined();
      expect(error).toMatchObject({ message: expect.stringContaining("found no client") });
    });
  });
});
