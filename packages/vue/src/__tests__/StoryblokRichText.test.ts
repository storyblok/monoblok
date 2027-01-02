import { describe, expect, it } from "vitest";
import StoryblokRichText from "../components/StoryblokRichText.vue";
import { useStoryblokRichText } from "../composables/use-storyblok-rich-text.ts";
import {
  createRichTextRenderer,
  type StoryblokVueRichTextComponentMap,
} from "../rich-text-renderer.ts";
import type { StoryblokRichTextInput } from "@storyblok/richtext";
import { mount } from "@vue/test-utils";
import {
  customRendererFixture,
  integrationFixtures,
  linkFixtures,
  linkMark,
  markFixtures,
  nodeFixtures,
  tableFixtures,
  text,
} from "@storyblok/richtext/test-utils";
import CustomBold from "./richtext/CustomBold.vue";
import CustomLink from "./richtext/CustomLink.vue";
import CustomCodeBlock from "./richtext/CustomCodeBlock.vue";
import CustomTable from "./richtext/CustomTable.vue";
import CustomText from "./richtext/CustomText.vue";
import HeadingWithRichText from "./richtext/HeadingWithRichText.vue";
import { h } from "vue";

describe("storyblok vue richtext rendering", () => {
  describe("input handling", () => {
    it("returns empty string for null input", () => {
      const wrapper = mount(StoryblokRichText, {
        props: {
          document: null,
        },
      });
      expect(wrapper.html({ raw: true })).toBe("");
    });
    it("returns empty string for undefined input", () => {
      const wrapper = mount(StoryblokRichText, {
        props: {
          document: undefined,
        },
      });
      expect(wrapper.html({ raw: true })).toBe("");
    });
    it("returns empty string for empty array", () => {
      const wrapper = mount(StoryblokRichText, {
        props: {
          document: [],
        },
      });
      expect(wrapper.html({ raw: true })).toBe("");
    });
  });
  describe("nodes", () => {
    nodeFixtures.forEach(({ title, input, expected }) => {
      it(title, () => {
        const wrapper = mount(StoryblokRichText, {
          props: {
            document: input,
          },
        });
        expect(wrapper.html({ raw: true })).toBe(expected);
      });
    });
  });
  describe("marks", () => {
    markFixtures.forEach(({ title, input, expected }) => {
      it(title, () => {
        const wrapper = mount(StoryblokRichText, {
          props: {
            document: input,
          },
        });
        expect(wrapper.html({ raw: true })).toBe(expected);
      });
    });
  });
  describe("links", () => {
    linkFixtures.forEach(({ title, input, expected }) => {
      it(title, () => {
        const wrapper = mount(StoryblokRichText, {
          props: {
            document: input,
          },
        });
        expect(wrapper.html({ raw: true })).toBe(expected);
      });
    });
  });
  describe("tables", () => {
    tableFixtures.forEach(({ title, input, expected }) => {
      it(title, () => {
        const wrapper = mount(StoryblokRichText, {
          props: {
            document: input,
          },
        });
        expect(wrapper.html({ raw: true })).toBe(expected);
      });
    });
  });
  describe("integration", () => {
    integrationFixtures.forEach(({ title, input, expected }) => {
      it(title, () => {
        const wrapper = mount(StoryblokRichText, {
          props: {
            document: input,
          },
        });
        expect(wrapper.html({ raw: true })).toBe(expected);
      });
    });
  });
  describe("custom components", () => {
    const node_and_mark = customRendererFixture.node_and_mark;
    it(node_and_mark.title, () => {
      const components: StoryblokVueRichTextComponentMap = {
        heading: ({ attrs }, { slots }) =>
          h(
            `h${attrs?.level ?? 6}`,
            {
              "data-type": "custom-heading",
              "data-level": attrs?.level ?? 6,
            },
            slots.default?.(),
          ),
        bold: CustomBold,
        link: CustomLink,
      };
      const wrapper = mount(StoryblokRichText, {
        props: {
          document: node_and_mark.input,
          components,
        },
      });
      expect(wrapper.html({ raw: true })).toBe(node_and_mark.expected);
    });
    const recursive = customRendererFixture.recursive;
    it(recursive.title, () => {
      const components: StoryblokVueRichTextComponentMap = {
        heading: ({ content, attrs }) =>
          h("h1", { "data-type": "custom-heading", "data-level": attrs?.level }, [
            h(StoryblokRichText, { document: content, components }),
          ]),
        bold: CustomBold,
      };
      const wrapper = mount(StoryblokRichText, {
        props: {
          document: recursive.input,
          components,
        },
      });

      expect(wrapper.html({ raw: true })).toBe(recursive.expected);
    });
    const code_block = customRendererFixture.code_block;
    it(code_block.title, () => {
      const components: StoryblokVueRichTextComponentMap = {
        code_block: CustomCodeBlock,
      };
      const wrapper = mount(StoryblokRichText, {
        props: {
          document: code_block.input,
          components,
        },
      });
      expect(wrapper.html({ raw: true })).toBe(code_block.expected);
    });
    const table = customRendererFixture.table;

    it(table.title, () => {
      const tableComponents: StoryblokVueRichTextComponentMap = {
        table: CustomTable,
        bold: CustomBold,
      };
      const wrapper = mount(StoryblokRichText, {
        props: {
          document: table.input,
          components: tableComponents,
        },
      });
      expect(wrapper.html({ raw: true })).toBe(table.expected);
    });
    const text_node = customRendererFixture.text_node;
    it(text_node.title, () => {
      const components: StoryblokVueRichTextComponentMap = {
        text: CustomText,
      };
      const wrapper = mount(StoryblokRichText, {
        props: {
          document: text_node.input,
          components,
          data: { prefix: "[prefix]" },
        },
      });
      expect(wrapper.html({ raw: true })).toBe(text_node.expected);
    });
    it("should use a custom text component for linked text", () => {
      const wrapper = mount(StoryblokRichText, {
        props: {
          document: {
            type: "paragraph",
            content: [
              text("plain "),
              text("linked ", [linkMark("/x")]),
              text("bold", [{ type: "bold" }, linkMark("/x")]),
            ],
          },
          components: { text: ({ text }) => text.toUpperCase() },
        },
      });
      expect(wrapper.element.textContent).toBe("PLAIN LINKED BOLD");
      expect(wrapper.findAll("a")).toHaveLength(1);
      expect(wrapper.find("a").element.textContent).toBe("LINKED BOLD");
    });
    const infinite_loop = customRendererFixture.infinite_loop_prevention;
    it(infinite_loop.title, () => {
      const components: StoryblokVueRichTextComponentMap = {
        heading: HeadingWithRichText,
      };
      const wrapper = mount(StoryblokRichText, {
        props: {
          document: infinite_loop.input,
          components,
        },
      });
      expect(wrapper.html({ raw: true })).toBe(infinite_loop.expected);
    });
  });
  describe("nesting", () => {
    it("should render each node once, however deeply it's nested", () => {
      // Every rendered node looks up its custom component, so counting the
      // lookups counts the renders.
      let paragraphRenders = 0;
      const components = new Proxy({} as StoryblokVueRichTextComponentMap, {
        get(target, key, receiver) {
          if (key === "paragraph") {
            paragraphRenders += 1;
          }
          return Reflect.get(target, key, receiver);
        },
      });
      let node: Record<string, unknown> = {
        type: "paragraph",
        content: [{ type: "text", text: "deep" }],
      };
      for (let depth = 0; depth < 16; depth += 1) {
        node = { type: "blockquote", content: [node] };
      }
      const document = { type: "doc", content: [node] } as unknown as StoryblokRichTextInput;

      const render = createRichTextRenderer({ components });
      const wrapper = mount({ render: () => render(document) });

      expect(wrapper.text()).toBe("deep");
      // Rendering children twice per level would render it 2^16 times.
      expect(paragraphRenders).toBe(1);
    });

    it("should render each node once through StoryblokRichText and useStoryblokRichText", () => {
      let attrReads = 0;
      const attrs = {
        get textAlign() {
          attrReads += 1;
          return "center";
        },
      };
      let node: Record<string, unknown> = {
        type: "paragraph",
        attrs,
        content: [{ type: "text", text: "deep" }],
      };
      for (let depth = 0; depth < 16; depth += 1) {
        node = { type: "blockquote", content: [node] };
      }
      const document = { type: "doc", content: [node] } as unknown as StoryblokRichTextInput;

      const componentWrapper = mount({
        render: () => h(StoryblokRichText, { document }),
      });
      expect(componentWrapper.text()).toBe("deep");
      expect(attrReads).toBe(1);

      attrReads = 0;
      const render = useStoryblokRichText({});
      const composableWrapper = mount({ render: () => render(document) });
      expect(composableWrapper.text()).toBe("deep");
      expect(attrReads).toBe(1);
    });

    it("should render children once for tables, static-children nodes, tagless nodes, and ignore emoji children", () => {
      const counts: Record<string, number> = {};
      const components = new Proxy({} as StoryblokVueRichTextComponentMap, {
        get(target, key, receiver) {
          if (typeof key === "string") {
            counts[key] = (counts[key] ?? 0) + 1;
          }
          return Reflect.get(target, key, receiver);
        },
      });
      const document = {
        type: "doc",
        content: [
          {
            type: "table",
            content: [
              {
                type: "tableRow",
                content: [
                  {
                    type: "tableCell",
                    content: [{ type: "paragraph", content: [{ type: "text", text: "cell" }] }],
                  },
                ],
              },
            ],
          },
          {
            type: "code_block",
            attrs: { class: "ts" },
            content: [{ type: "text", text: "const x = 1" }],
          },
          {
            type: "doc",
            content: [
              { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "nested" }] },
            ],
          },
          {
            type: "emoji",
            attrs: { emoji: "🔥" },
            content: [{ type: "blockquote", content: [{ type: "text", text: "unused" }] }],
          },
        ],
      } as unknown as StoryblokRichTextInput;

      const render = createRichTextRenderer({ components });
      const wrapper = mount({ render: () => render(document) });

      expect(wrapper.html({ raw: true })).toContain("<td><p>cell</p></td>");
      expect(wrapper.html({ raw: true })).toContain("const x = 1");
      expect(wrapper.html({ raw: true })).toContain("<h2>nested</h2>");
      expect(wrapper.html({ raw: true })).toContain("🔥");
      expect(counts.tableRow).toBe(1);
      expect(counts.tableCell).toBe(1);
      expect(counts.paragraph).toBe(1);
      expect(counts.heading).toBe(1);
      expect(counts.text).toBe(3);
      expect(counts.blockquote ?? 0).toBe(0);
    });

    it("should preserve custom component slot behavior when content is empty or present", () => {
      const slotPresence: boolean[] = [];
      const components: StoryblokVueRichTextComponentMap = {
        paragraph: (_props, { slots }) => {
          slotPresence.push(Boolean(slots.default));
          return h("p", { "data-custom": "true" }, slots.default?.());
        },
      };
      const document = {
        type: "doc",
        content: [
          { type: "paragraph", content: [] },
          { type: "paragraph", content: [{ type: "text", text: "hello" }] },
        ],
      } as unknown as StoryblokRichTextInput;

      const wrapper = mount(StoryblokRichText, {
        props: { document, components },
      });

      expect(slotPresence).toEqual([false, true]);
      expect(wrapper.html({ raw: true })).toBe(
        '<p data-custom="true"></p><p data-custom="true">hello</p>',
      );
    });
  });
});
