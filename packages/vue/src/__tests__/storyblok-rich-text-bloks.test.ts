import { beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { defineComponent, h, nextTick, ref } from "vue";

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

  describe("createRichTextRenderer in a component defined once in setup", () => {
    const Counter = defineComponent({
      setup() {
        const count = ref(0);
        return () => h("button", { onClick: () => count.value++ }, String(count.value));
      },
    });
    const counterDocument = (text: string): StoryblokRichTextInput => ({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text }] },
        { type: "blok", attrs: { id: "b", body: [{ _uid: "1", component: "counter" }] } },
      ],
    });

    // The documented pattern: the component is created once in `setup`, not inline in `:is`.
    const mountDocumented = () => {
      const document = ref(counterDocument("First"));
      const unrelated = ref(0);
      const App = defineComponent(() => {
        const render = createRichTextRenderer();
        const RichText = () => render(document.value);
        return () => h("div", [h("span", unrelated.value), h(RichText)]);
      });
      const wrapper = mount(App, {
        global: { plugins: [createStoryblok({ components: { counter: Counter } })] },
      });
      return { wrapper, document, unrelated };
    };

    it("should keep the state of embedded blocks when the parent re-renders", async () => {
      const { wrapper, unrelated } = mountDocumented();
      await wrapper.find("button").trigger("click");
      expect(wrapper.find("button").text()).toBe("1");

      unrelated.value++;
      await nextTick();

      expect(wrapper.find("span").text()).toBe("1");
      expect(wrapper.find("button").text()).toBe("1");
    });

    it("should render changes to the document", async () => {
      const { wrapper, document } = mountDocumented();
      await wrapper.find("button").trigger("click");

      document.value = counterDocument("Changed");
      await nextTick();

      expect(wrapper.find("p").text()).toBe("Changed");
      expect(wrapper.find("button").text()).toBe("1");
    });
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

describe("StoryblokRichText with malformed embedded blocks", () => {
  // Content can be malformed, e.g. after a migration, so the documents aren't typed.
  const documentWithBody = (body: unknown) => ({
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "Intro" }] },
      { type: "blok", attrs: { id: "blok-1", body } },
    ],
  });
  const mountDocument = (document: object) =>
    mount(
      defineComponent(() => () => h(StoryblokRichText, { document })),
      {
        global: { plugins: [registry()] },
      },
    );

  it.each([
    ["an object", { _uid: "1", component: "teaser" }],
    ["null", null],
    ["a string", "teaser"],
  ])("should render the rest of the document when body is %s", (_, body) => {
    const wrapper = mountDocument(documentWithBody(body));

    expect(wrapper.find("p").text()).toBe("Intro");
    expect(wrapper.find("h2").exists()).toBe(false);
  });

  it("should skip empty entries in body", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const wrapper = mountDocument(
      documentWithBody([null, { _uid: "2", component: "teaser", headline: "Second" }]),
    );

    expect(wrapper.findAll("h2").map((h2) => h2.text())).toEqual(["Second"]);
    warn.mockRestore();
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
