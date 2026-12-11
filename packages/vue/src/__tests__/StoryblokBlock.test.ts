import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import { defineAsyncComponent, defineComponent, h, nextTick, ref } from "vue";
import type { Component } from "vue";
import { flushPromises, mount } from "@vue/test-utils";

import { StoryblokBlock, StoryblokRichText, StoryblokVue } from "../index";
import type { StoryblokBlockData, StoryblokVueOptions } from "../types";
import CustomFallback from "./components/CustomFallback.vue";
import FeaturedPosts from "./components/FeaturedPosts.vue";
import Teaser from "./components/Teaser.vue";

const renderBlock = async (
  block: StoryblokBlockData,
  {
    components = {},
    options = {},
  }: { components?: Record<string, Component>; options?: StoryblokVueOptions } = {},
) => {
  const wrapper = mount(() => h(StoryblokBlock, { block }), {
    global: { plugins: [[StoryblokVue, options]], components },
  });
  await flushPromises();
  return wrapper;
};

const block = (component: string): StoryblokBlockData => ({ _uid: "1", component });

describe("StoryblokBlock", () => {
  let error: MockInstance<typeof console.error>;

  beforeEach(() => {
    error = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("when the component is not registered", () => {
    it("should render nothing and suggest the PascalCase name", async () => {
      const wrapper = await renderBlock(block("featured_posts"));

      expect(wrapper.find("[data-test=featured-posts]").exists()).toBe(false);
      expect(error).toHaveBeenCalledWith(
        'Component could not be found for block "featured_posts"! Register it as "FeaturedPosts": app.component("FeaturedPosts", FeaturedPosts) in Vue, or a storyblok/FeaturedPosts.vue file in Nuxt.',
      );
    });

    it("should suggest the raw name when the PascalCase name is not a valid identifier", async () => {
      await renderBlock(block("teaser_"));

      expect(error).toHaveBeenCalledWith(
        'Component could not be found for block "teaser_"! Register it as "teaser_": app.component("teaser_", YourComponent) in Vue.',
      );
    });

    it("should report a block named like StoryblokBlock as missing instead of rendering itself", async () => {
      await renderBlock(block("storyblok_block"));

      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('Component could not be found for block "storyblok_block"!'),
      );
    });

    it("should render the fallback for a block named like StoryblokBlock", async () => {
      const wrapper = await renderBlock(block("storyblok_block"), {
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
      const wrapper = await renderBlock(block("featured_posts"), {
        components: { [name]: FeaturedPosts },
      });

      expect(wrapper.find("[data-test=featured-posts]").text()).toBe("FeaturedPosts works");
      expect(error).not.toHaveBeenCalled();
    });
  });

  describe("fallback component", () => {
    it("should render the default fallback when enableFallbackComponent is true", async () => {
      const wrapper = await renderBlock(block("featured_posts"), {
        options: { enableFallbackComponent: true },
      });

      // The default fallback is an async component, so it renders after a few ticks.
      await vi.waitFor(() =>
        expect(wrapper.find(".fallback-component").text()).toContain(
          "Component could not be found for block featured_posts! Is it configured correctly?",
        ),
      );
    });

    it("should prefer the registered component over the fallback", async () => {
      const wrapper = await renderBlock(block("featured_posts"), {
        components: { FeaturedPosts },
        options: { enableFallbackComponent: true },
      });

      expect(wrapper.find("[data-test=featured-posts]").exists()).toBe(true);
      expect(wrapper.find(".fallback-component").exists()).toBe(false);
    });

    it("should render the custom fallback component", async () => {
      const wrapper = await renderBlock(block("teaser"), {
        components: { CustomFallback },
        options: { enableFallbackComponent: true, customFallbackComponent: "CustomFallback" },
      });

      expect(wrapper.find("[data-test=custom-fallback]").text()).toBe("Custom fallback for teaser");
    });

    it("should not render the custom fallback when enableFallbackComponent is false", async () => {
      const wrapper = await renderBlock(block("teaser"), {
        components: { CustomFallback },
        options: { enableFallbackComponent: false, customFallbackComponent: "CustomFallback" },
      });

      expect(wrapper.find("[data-test=custom-fallback]").exists()).toBe(false);
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('Component could not be found for block "teaser"!'),
      );
    });

    it("should log an error when the custom fallback is not registered", async () => {
      await renderBlock(block("teaser"), {
        options: { enableFallbackComponent: true, customFallbackComponent: "CustomFallback" },
      });

      expect(error).toHaveBeenCalledWith(
        'Is the Fallback component "CustomFallback" registered properly?',
      );
    });
  });

  it("should render the new component when the block's component changes", async () => {
    const current = ref(block("featured_posts"));
    const Switching = defineComponent(() => () => h(StoryblokBlock, { block: current.value }));
    const wrapper = mount(Switching, {
      global: { plugins: [StoryblokVue], components: { FeaturedPosts, Teaser } },
    });
    expect(wrapper.find("[data-test=featured-posts]").exists()).toBe(true);

    current.value = { _uid: "2", component: "teaser" };
    await nextTick();

    expect(wrapper.find("[data-test=teaser]").exists()).toBe(true);
    expect(wrapper.find("[data-test=featured-posts]").exists()).toBe(false);
  });

  describe("block prop", () => {
    // Renders the props it receives, so a test can check which one was set.
    const propsProbe = (props: string[] | Record<string, unknown>) =>
      defineComponent({
        props,
        setup: (received) => () => h("article", { "data-test": "probe" }, JSON.stringify(received)),
      });
    const LegacyTeaser = propsProbe({ blok: { type: Object, required: true } });

    const receivedProps = (wrapper: ReturnType<typeof mount>) =>
      JSON.parse(wrapper.find("[data-test=probe]").text());

    it.each([
      ["object", LegacyTeaser],
      ["array", propsProbe(["blok"])],
    ])(
      "should pass `blok` to a component that declares only `blok` (%s form)",
      async (_, Teaser) => {
        const wrapper = await renderBlock(block("teaser"), { components: { Teaser } });

        expect(receivedProps(wrapper)).toEqual({ blok: block("teaser") });
        expect(wrapper.find("[data-test=probe]").attributes()).not.toHaveProperty("block");
      },
    );

    it("should pass `block` to a component that declares both `block` and `blok`", async () => {
      const wrapper = await renderBlock(block("teaser"), {
        components: { Teaser: propsProbe(["block", "blok"]) },
      });

      expect(receivedProps(wrapper)).toEqual({ block: block("teaser") });
    });

    it("should pass `blok` to an async component, like a Nuxt global component, that declares only `blok`", async () => {
      const wrapper = await renderBlock(block("teaser"), {
        components: { Teaser: defineAsyncComponent(async () => LegacyTeaser) },
      });

      await vi.waitFor(() => expect(receivedProps(wrapper)).toEqual({ blok: block("teaser") }));
      expect(wrapper.find("[data-test=probe]").attributes()).not.toHaveProperty("block");
    });

    it("should pass `blok` to a component that declares only `blok` inside rich text", async () => {
      const document = {
        type: "doc",
        content: [{ type: "blok", attrs: { id: "1", body: [block("teaser")] } }],
      };
      const wrapper = mount(() => h(StoryblokRichText, { document }), {
        global: { plugins: [StoryblokVue], components: { Teaser: LegacyTeaser } },
      });
      await flushPromises();

      expect(receivedProps(wrapper)).toEqual({ blok: block("teaser") });
    });
  });
});
