import { beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { defineComponent, h } from "vue";

import type { StoryblokRichTextInput } from "@storyblok/richtext";

import StoryblokRichText from "../components/StoryblokRichText.vue";
import { createStoryblok } from "../registry";
import { createRichTextRenderer } from "../rich-text-renderer";
import { resetWarnings } from "../warn";
import Fallback from "./blocks/Fallback.vue";
import Teaser from "./blocks/Teaser.vue";
import CustomBlok from "./richtext/CustomBlok.vue";

const documentWithBloks: StoryblokRichTextInput = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "Intro" }] },
    {
      type: "blok",
      attrs: {
        id: "blok-1",
        body: [
          { _uid: "1", component: "teaser", headline: "First" },
          { _uid: "2", component: "teaser", headline: "Second" },
        ],
      },
    },
  ],
};

const imageDocument: StoryblokRichTextInput = {
  type: "doc",
  content: [{ type: "image", attrs: { src: "https://a.storyblok.com/f/1/100x100/abc/image.jpg" } }],
};

const registry = () => createStoryblok({ components: { teaser: Teaser }, fallback: Fallback });

describe("StoryblokRichText with registered block components", () => {
  it("should render embedded bloks with the registered components", () => {
    const wrapper = mount(StoryblokRichText, {
      props: { document: documentWithBloks },
      global: { plugins: [registry()] },
    });

    expect(wrapper.find("p").text()).toBe("Intro");
    expect(wrapper.findAll("h2").map((h2) => h2.text())).toEqual(["First", "Second"]);
  });

  it("should use components.blok over the registry", () => {
    const wrapper = mount(StoryblokRichText, {
      props: { document: documentWithBloks, components: { blok: CustomBlok } },
      global: { plugins: [registry()] },
    });

    expect(wrapper.find(".custom-blok").text()).toBe("2");
    expect(wrapper.find("h2").exists()).toBe(false);
  });

  it("should render embedded bloks from createRichTextRenderer", () => {
    const render = createRichTextRenderer();
    const App = defineComponent(() => {
      return () => h("div", render(documentWithBloks));
    });

    const wrapper = mount(App, { global: { plugins: [registry()] } });

    expect(wrapper.findAll("h2")).toHaveLength(2);
  });

  it("should pass data from createRichTextRenderer to custom components", () => {
    const Paragraph = defineComponent({
      props: { context: { type: Object, required: true } },
      setup: (props) => () => h("p", String(props.context.data)),
    });
    const App = defineComponent(() => {
      const render = createRichTextRenderer({
        data: "from-data",
        components: { paragraph: Paragraph },
      });
      return () => h("div", render(documentWithBloks));
    });

    const wrapper = mount(App, { global: { plugins: [registry()] } });

    expect(wrapper.find("p").text()).toBe("from-data");
  });

  it("should treat a bare optimize-image attribute as true", () => {
    const wrapper = mount(StoryblokRichText, {
      props: { document: imageDocument },
      attrs: { "optimize-image": "" },
    });

    expect(wrapper.find("img").attributes("src")).toContain("/m/");
  });
});

describe("StoryblokRichText without registered block components", () => {
  beforeEach(() => {
    resetWarnings();
  });

  it("should render nothing for bloks without a registry and warn once", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const wrapper = mount(StoryblokRichText, { props: { document: documentWithBloks } });
    mount(StoryblokRichText, { props: { document: documentWithBloks } });

    expect(wrapper.find("p").text()).toBe("Intro");
    expect(wrapper.find("h2").exists()).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain("createStoryblok");
    warn.mockRestore();
  });

  it("should render bloks with components.blok", () => {
    const wrapper = mount(StoryblokRichText, {
      props: { document: documentWithBloks, components: { blok: CustomBlok } },
    });

    expect(wrapper.find(".custom-blok").text()).toBe("2");
  });
});
