import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, Suspense, withDirectives, resolveDirective } from "vue";
import { flushPromises, mount } from "@vue/test-utils";

import { apiPlugin, StoryblokVue, useStoryblok, useStoryblokApi } from "../index";
import type { SbVueSDKOptions } from "../types";

const ACCESS_TOKEN = "OurklwV5XsDJTIE1NJaD2wtt";

const install = (options: SbVueSDKOptions) =>
  mount(() => h("div"), { global: { plugins: [[StoryblokVue, options]] } });

describe("StoryblokVue", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("v-editable", () => {
    const renderEditable = (blok: Record<string, unknown>) => {
      const Editable = defineComponent(() => {
        const editable = resolveDirective("editable")!;
        return () => withDirectives(h("div", { "data-test": "editable" }), [[editable, blok]]);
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

    it("should add nothing to a blok without _editable data", () => {
      const el = renderEditable({});

      expect(el.attributes("data-blok-c")).toBeUndefined();
      expect(el.attributes("data-blok-uid")).toBeUndefined();
      expect(el.classes()).not.toContain("storyblok__outline");
    });
  });

  describe("useStoryblokApi", () => {
    it("should return a client when apiPlugin is used", () => {
      install({ accessToken: ACCESS_TOKEN, use: [apiPlugin] });

      expect(typeof useStoryblokApi().get).toBe("function");
    });

    it("should log an error when no access token is provided", () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});

      install({ use: [apiPlugin] });

      expect(error).toHaveBeenCalledWith(
        expect.stringContaining("You need to provide an access token"),
      );
    });

    it("should log an error when apiPlugin is not used", () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});

      install({ accessToken: ACCESS_TOKEN });

      expect(useStoryblokApi()).toBeNull();
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining("You can't use useStoryblokApi if you're not loading apiPlugin"),
      );
    });
  });

  describe("useStoryblok", () => {
    it("should log an error and return no story when apiPlugin is not used", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      let story: Awaited<ReturnType<typeof useStoryblok>> | undefined;
      const Story = defineComponent(async () => {
        story = await useStoryblok("home");
        return () => h("div");
      });

      mount(() => h(Suspense, null, { default: () => h(Story) }), {
        global: { plugins: [[StoryblokVue, { accessToken: ACCESS_TOKEN }]] },
      });
      await flushPromises();

      expect(story?.value).toBeNull();
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining("You can't use useStoryblok if you're not loading apiPlugin"),
      );
    });
  });
});
