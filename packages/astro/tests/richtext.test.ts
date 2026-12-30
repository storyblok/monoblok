import { beforeEach, describe, expect, it, vi } from "vitest";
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
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import StoryblokRichText from "../src/components/StoryblokRichText.astro";
import Heading from "./richtext/Heading.astro";
import HeadingWithRichText from "./richtext/HeadingWithRichText.astro";
import Bold from "./richtext/Bold.astro";
import CustomLink from "./richtext/CustomLink.astro";
import CodeBlock from "./richtext/CodeBlock.astro";
import CustomTable from "./richtext/CustomTable.astro";
import CustomText from "./richtext/CustomText.astro";
import Blok from "./richtext/Blok.astro";
import { resetMissingBlokWarning } from "../src/richtext-helpers";
// Removes source file and location attributes that Astro adds for hydration
const clean = (result: string) =>
  result
    .replace(/ data-astro-source-file="[^"]*"/g, "")
    .replace(/ data-astro-source-loc="[^"]*"/g, "");

describe("storyblok Richtext", async () => {
  describe("input handling", async () => {
    it("should return empty string for null input", async () => {
      const container = await AstroContainer.create();
      const result = await container.renderToString(StoryblokRichText, {
        props: {
          document: null,
        },
      });
      expect(clean(result)).toBe("");
    });
    it("should return empty string for undefined input", async () => {
      const container = await AstroContainer.create();
      const result = await container.renderToString(StoryblokRichText, {
        props: {
          document: undefined,
        },
      });
      expect(result).toBe("");
    });
    it("should return empty string for empty array", async () => {
      const container = await AstroContainer.create();
      const result = await container.renderToString(StoryblokRichText, {
        props: {
          document: [],
        },
      });
      expect(result).toBe("");
    });
  });
  describe("nodes", async () => {
    nodeFixtures.forEach(({ title, input, expected }) => {
      it(title, async () => {
        const container = await AstroContainer.create();
        const result = await container.renderToString(StoryblokRichText, {
          props: {
            document: input,
          },
        });
        expect(clean(result)).toBe(expected);
      });
    });
  });
  describe("tables", async () => {
    tableFixtures.forEach(({ title, input, expected }) => {
      it(title, async () => {
        const container = await AstroContainer.create();

        const result = await container.renderToString(StoryblokRichText, {
          props: {
            document: input,
          },
        });
        expect(clean(result)).toBe(expected);
      });
    });
  });
  describe("marks", async () => {
    markFixtures.forEach(({ title, input, expected }) => {
      it(title, async () => {
        const container = await AstroContainer.create();

        const result = await container.renderToString(StoryblokRichText, {
          props: {
            document: input,
          },
        });
        expect(clean(result)).toBe(expected);
      });
    });
  });

  describe("links", async () => {
    linkFixtures.forEach(({ title, input, expected }) => {
      it(title, async () => {
        const container = await AstroContainer.create();

        const result = await container.renderToString(StoryblokRichText, {
          props: {
            document: input,
          },
        });
        expect(clean(result)).toBe(expected);
      });
    });
  });
  describe("integration", async () => {
    integrationFixtures.forEach(({ title, input, expected }) => {
      it(title, async () => {
        const container = await AstroContainer.create();
        const result = await container.renderToString(StoryblokRichText, {
          props: {
            document: input,
          },
        });
        expect(clean(result)).toBe(expected);
      });
    });
  });
  describe("custom renderers", async () => {
    const node_and_mark = customRendererFixture.node_and_mark;
    it(node_and_mark.title, async () => {
      const container = await AstroContainer.create();
      const result = await container.renderToString(StoryblokRichText, {
        props: {
          document: node_and_mark.input,
          components: {
            heading: Heading,
            bold: Bold,
            link: CustomLink,
          },
        },
      });
      expect(clean(result)).toBe(node_and_mark.expected);
    });
    const recursive = customRendererFixture.recursive;
    it(recursive.title, async () => {
      const container = await AstroContainer.create();

      const result = await container.renderToString(StoryblokRichText, {
        props: {
          document: recursive.input,
          components: {
            heading: Heading,
            bold: Bold,
          },
        },
      });
      expect(clean(result)).toBe(recursive.expected);
    });
    const code_block = customRendererFixture.code_block;
    it(code_block.title, async () => {
      const container = await AstroContainer.create();

      const result = await container.renderToString(StoryblokRichText, {
        props: {
          document: code_block.input,
          components: {
            code_block: CodeBlock,
          },
        },
      });
      expect(clean(result)).toBe(code_block.expected);
    });
    const table = customRendererFixture.table;
    it(table.title, async () => {
      const container = await AstroContainer.create();
      const result = await container.renderToString(StoryblokRichText, {
        props: {
          document: table.input,
          components: {
            table: CustomTable,
            bold: Bold,
          },
        },
      });
      expect(clean(result)).toBe(table.expected);
    });
    const text_node = customRendererFixture.text_node;
    it(text_node.title, async () => {
      const container = await AstroContainer.create();
      const result = await container.renderToString(StoryblokRichText, {
        props: {
          document: text_node.input,
          data: { prefix: "[prefix]" },
          components: {
            text: CustomText,
          },
        },
      });
      expect(clean(result)).toBe(text_node.expected);
    });
    it("uses a custom text component for linked text", async () => {
      const container = await AstroContainer.create();
      const result = await container.renderToString(StoryblokRichText, {
        props: {
          document: {
            type: "paragraph",
            content: [
              text("plain"),
              text("linked", [linkMark("/x")]),
              text("bold", [{ type: "bold" }, linkMark("/x")]),
            ],
          },
          data: { prefix: "-" },
          components: { text: CustomText },
        },
      });
      expect(clean(result)).toBe('<p>- PLAIN<a href="/x">- LINKED- BOLD</a></p>');
    });
    const infinite_loop = customRendererFixture.infinite_loop_prevention;
    it(infinite_loop.title, async () => {
      const container = await AstroContainer.create();
      const result = await container.renderToString(StoryblokRichText, {
        props: {
          document: infinite_loop.input,
          components: {
            heading: HeadingWithRichText,
          },
        },
      });
      expect(clean(result)).toBe(infinite_loop.expected);
    });
  });

  describe("blok nodes", async () => {
    const document = {
      type: "doc",
      content: [
        {
          type: "blok",
          attrs: {
            id: "x",
            body: [{ _uid: "1", component: "teaser" }],
          },
        },
      ],
    };

    beforeEach(() => {
      resetMissingBlokWarning();
    });

    it("should render nothing and warn when no `components.blok` is provided", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const container = await AstroContainer.create();

      const result = await container.renderToString(StoryblokRichText, {
        props: { document },
      });

      expect(result.trim()).toBe("");
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("[storyblok]"));
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("components.blok"));

      warn.mockRestore();
    });

    it("should warn outside dev too", async () => {
      vi.stubEnv("DEV", false);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const container = await AstroContainer.create();

      await container.renderToString(StoryblokRichText, { props: { document } });

      expect(warn).toHaveBeenCalledWith(expect.stringContaining("components.blok"));

      warn.mockRestore();
      vi.unstubAllEnvs();
    });

    it("should warn only once across renders and blok nodes", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const container = await AstroContainer.create();
      const twoBloks = { ...document, content: [...document.content, ...document.content] };

      await container.renderToString(StoryblokRichText, { props: { document: twoBloks } });
      await container.renderToString(StoryblokRichText, { props: { document } });

      expect(warn).toHaveBeenCalledTimes(1);

      warn.mockRestore();
    });

    it("should not warn with `warnings={false}`, without silencing other instances", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const container = await AstroContainer.create();

      await container.renderToString(StoryblokRichText, { props: { document, warnings: false } });
      expect(warn).not.toHaveBeenCalled();

      await container.renderToString(StoryblokRichText, { props: { document } });
      expect(warn).toHaveBeenCalledTimes(1);

      warn.mockRestore();
    });

    it("should render through the component passed in `components.blok`", async () => {
      const container = await AstroContainer.create();

      const result = await container.renderToString(StoryblokRichText, {
        props: { document, components: { blok: Blok } },
      });

      expect(result).toContain("teaser");
    });
  });

  describe("optimizeImage", async () => {
    const document = {
      type: "doc",
      content: [
        {
          type: "image",
          attrs: { src: "https://example.com/image.jpg", alt: "Image" },
        },
      ],
    };

    it("should apply optimized attributes as HTML attributes, not a serialized blob", async () => {
      const container = await AstroContainer.create();

      const result = await container.renderToString(StoryblokRichText, {
        props: { document, optimizeImage: { width: 800 } },
      });

      expect(clean(result)).toContain('width="800"');
      expect(result).not.toContain("attrs=");
    });

    it("should override src with the optimized URL", async () => {
      const container = await AstroContainer.create();

      const result = await container.renderToString(StoryblokRichText, {
        props: { document, optimizeImage: { width: 800 } },
      });

      expect(clean(result)).toContain('src="https://example.com/image.jpg/m/800x0/"');
    });
  });
});
