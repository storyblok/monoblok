import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import { defineComponent, h, nextTick, ref } from "vue";
import type { Component } from "vue";
import { flushPromises, mount } from "@vue/test-utils";

import { StoryblokComponent, StoryblokVue } from "../index";
import type { SbBlokData, SbVueSDKOptions } from "../types";
import CustomFallback from "./components/CustomFallback.vue";
import FeaturedPosts from "./components/FeaturedPosts.vue";
import Teaser from "./components/Teaser.vue";

const renderBlok = async (
  blok: SbBlokData,
  {
    components = {},
    options = {},
  }: { components?: Record<string, Component>; options?: SbVueSDKOptions } = {},
) => {
  const wrapper = mount(() => h(StoryblokComponent, { blok }), {
    global: { plugins: [[StoryblokVue, options]], components },
  });
  await flushPromises();
  return wrapper;
};

const blok = (component: string): SbBlokData => ({ _uid: "1", component });

describe("StoryblokComponent", () => {
  let error: MockInstance<typeof console.error>;

  beforeEach(() => {
    error = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("when the component is not registered", () => {
    it("should render nothing and suggest the PascalCase name", async () => {
      const wrapper = await renderBlok(blok("featured_posts"));

      expect(wrapper.find("[data-test=featured-posts]").exists()).toBe(false);
      expect(error).toHaveBeenCalledWith(
        'Component could not be found for blok "featured_posts"! Register it as "FeaturedPosts": app.component("FeaturedPosts", FeaturedPosts) in Vue, or a storyblok/FeaturedPosts.vue file in Nuxt.',
      );
    });

    it("should suggest the raw name when the PascalCase name is not a valid identifier", async () => {
      await renderBlok(blok("teaser_"));

      expect(error).toHaveBeenCalledWith(
        'Component could not be found for blok "teaser_"! Register it as "teaser_": app.component("teaser_", YourComponent) in Vue.',
      );
    });

    it("should report a blok named like StoryblokComponent as missing instead of rendering itself", async () => {
      await renderBlok(blok("storyblok_component"));

      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('Component could not be found for blok "storyblok_component"!'),
      );
    });

    it("should render the fallback for a blok named like StoryblokComponent", async () => {
      const wrapper = await renderBlok(blok("storyblok_component"), {
        options: { enableFallbackComponent: true },
      });

      await vi.waitFor(() => expect(wrapper.find(".fallback-component").exists()).toBe(true));
    });
  });

  describe("name resolution", () => {
    it.each([
      ["PascalCase", "FeaturedPosts"],
      ["kebab-case", "featured-posts"],
      ["raw underscored", "featured_posts"],
    ])("should render a component registered under the %s name", async (_, name) => {
      const wrapper = await renderBlok(blok("featured_posts"), {
        components: { [name]: FeaturedPosts },
      });

      expect(wrapper.find("[data-test=featured-posts]").text()).toBe("FeaturedPosts works");
      expect(error).not.toHaveBeenCalled();
    });
  });

  describe("fallback component", () => {
    it("should render the default fallback when enableFallbackComponent is true", async () => {
      const wrapper = await renderBlok(blok("featured_posts"), {
        options: { enableFallbackComponent: true },
      });

      // The default fallback is an async component, so it renders after a few ticks.
      await vi.waitFor(() =>
        expect(wrapper.find(".fallback-component").text()).toContain(
          "Component could not be found for blok featured_posts! Is it configured correctly?",
        ),
      );
    });

    it("should prefer the registered component over the fallback", async () => {
      const wrapper = await renderBlok(blok("featured_posts"), {
        components: { FeaturedPosts },
        options: { enableFallbackComponent: true },
      });

      expect(wrapper.find("[data-test=featured-posts]").exists()).toBe(true);
      expect(wrapper.find(".fallback-component").exists()).toBe(false);
    });

    it("should render the custom fallback component", async () => {
      const wrapper = await renderBlok(blok("teaser"), {
        components: { CustomFallback },
        options: { enableFallbackComponent: true, customFallbackComponent: "CustomFallback" },
      });

      expect(wrapper.find("[data-test=custom-fallback]").text()).toBe("Custom fallback for teaser");
    });

    it("should not render the custom fallback when enableFallbackComponent is false", async () => {
      const wrapper = await renderBlok(blok("teaser"), {
        components: { CustomFallback },
        options: { enableFallbackComponent: false, customFallbackComponent: "CustomFallback" },
      });

      expect(wrapper.find("[data-test=custom-fallback]").exists()).toBe(false);
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('Component could not be found for blok "teaser"!'),
      );
    });

    it("should log an error when the custom fallback is not registered", async () => {
      await renderBlok(blok("teaser"), {
        options: { enableFallbackComponent: true, customFallbackComponent: "CustomFallback" },
      });

      expect(error).toHaveBeenCalledWith(
        'Is the Fallback component "CustomFallback" registered properly?',
      );
    });
  });

  it("should render the new component when the blok's component changes", async () => {
    const current = ref(blok("featured_posts"));
    const Switching = defineComponent(() => () => h(StoryblokComponent, { blok: current.value }));
    const wrapper = mount(Switching, {
      global: { plugins: [StoryblokVue], components: { FeaturedPosts, Teaser } },
    });
    expect(wrapper.find("[data-test=featured-posts]").exists()).toBe(true);

    current.value = { _uid: "2", component: "teaser" };
    await nextTick();

    expect(wrapper.find("[data-test=teaser]").exists()).toBe(true);
    expect(wrapper.find("[data-test=featured-posts]").exists()).toBe(false);
  });
});
