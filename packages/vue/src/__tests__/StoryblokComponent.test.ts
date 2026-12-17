import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import { defineComponent, h, ref, resolveComponent } from "vue";
import type { Component } from "vue";
import { flushPromises, mount } from "@vue/test-utils";

import type { StoryblokBlockData, StoryblokVueOptions } from "../types";

const blok: StoryblokBlockData = { _uid: "1", component: "teaser" };

const LegacyTeaser = defineComponent({
  props: { blok: { type: Object, required: true } },
  setup: (props) => () =>
    h("article", { "data-test": "legacy-teaser" }, String(props.blok.component)),
});

describe("StoryblokComponent (deprecated)", () => {
  // The deprecation warning is logged once per module, so each test loads a
  // fresh copy of the SDK.
  let sdk: typeof import("../index");
  let warn: MockInstance<typeof console.warn>;

  beforeEach(async () => {
    vi.resetModules();
    sdk = await import("../index");
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const render = async (
    renderFn: () => ReturnType<typeof h>,
    {
      components = {},
      options = {},
    }: { components?: Record<string, Component>; options?: StoryblokVueOptions } = {},
  ) => {
    const wrapper = mount(renderFn, {
      global: { plugins: [[sdk.StoryblokVue, options]], components },
    });
    await flushPromises();
    return wrapper;
  };

  it("should pass the block to the registered component as `blok`", async () => {
    const wrapper = await render(() => h(sdk.StoryblokComponent, { blok }), {
      components: { Teaser: LegacyTeaser },
    });

    expect(wrapper.find("[data-test=legacy-teaser]").text()).toBe("teaser");
  });

  it("should pass the block as `block` to a component that declares `block`", async () => {
    const Renamed = defineComponent({
      props: { block: { type: Object, required: true } },
      setup: (props) => () =>
        h("article", { "data-test": "renamed-teaser" }, String(props.block.component)),
    });
    const wrapper = await render(() => h(sdk.StoryblokComponent, { blok }), {
      components: { Teaser: Renamed },
    });

    const article = wrapper.find("[data-test=renamed-teaser]");
    expect(article.text()).toBe("teaser");
    expect(article.attributes()).not.toHaveProperty("blok");
  });

  it("should be registered globally by the plugin", async () => {
    const wrapper = await render(() => h(resolveComponent("StoryblokComponent"), { blok }), {
      components: { Teaser: LegacyTeaser },
    });

    expect(wrapper.find("[data-test=legacy-teaser]").exists()).toBe(true);
  });

  it("should log a deprecation warning once", async () => {
    await render(() => [h(sdk.StoryblokComponent, { blok }), h(sdk.StoryblokComponent, { blok })], {
      components: { Teaser: LegacyTeaser },
    });

    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("`StoryblokComponent` is deprecated"),
    );
  });

  it("should expose the rendered component's ref", async () => {
    const componentRef = ref<{ value?: unknown }>();
    await render(() => h(sdk.StoryblokComponent, { blok, ref: componentRef }), {
      components: { Teaser: LegacyTeaser },
    });

    expect(componentRef.value?.value).toBeTruthy();
  });

  it("should render the default fallback for an unregistered block", async () => {
    const wrapper = await render(() => h(sdk.StoryblokComponent, { blok }), {
      options: { enableFallbackComponent: true },
    });

    await vi.waitFor(() =>
      expect(wrapper.find(".fallback-component").text()).toContain(
        "Component could not be found for block teaser!",
      ),
    );
  });

  it("should not render `StoryblokBlock` for a block named `storyblok_block`", async () => {
    const wrapper = await render(() =>
      h(sdk.StoryblokComponent, { blok: { component: "storyblok_block" } }),
    );

    expect(wrapper.html()).toBe("<!--v-if-->");
  });
});
