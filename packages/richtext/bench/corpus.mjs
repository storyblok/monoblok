// Deterministic corpus of rich text documents used by the benchmark and the
// golden-output check. Plain ESM so it runs on the built `dist/` with no tooling.

/** Small seeded PRNG so every run produces the same documents. */
function prng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS =
  "lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua storyblok content headless <tag> & 'quote' \"double\"".split(
    " ",
  );

const SIMPLE_MARKS = ["bold", "italic", "strike", "underline", "code", "superscript", "subscript"];

export function generateDoc({ seed = 1, blocks = 200 } = {}) {
  const rand = prng(seed);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const sentence = (n) => Array.from({ length: n }, () => pick(WORDS)).join(" ");

  const link = () => {
    const r = rand();
    if (r < 0.4) {
      return {
        type: "link",
        attrs: {
          href: `/page-${Math.floor(rand() * 20)}`,
          uuid: "abc-123",
          anchor: rand() < 0.3 ? "section" : null,
          target: rand() < 0.5 ? "_blank" : null,
          linktype: "story",
        },
      };
    }
    if (r < 0.5) {
      return { type: "link", attrs: { href: "mailto:hello@example.com", linktype: "email" } };
    }
    return {
      type: "link",
      attrs: {
        href: `https://example.com/${Math.floor(rand() * 20)}`,
        linktype: "url",
        target: "_self",
        custom: rand() < 0.3 ? { rel: "nofollow", title: "Example" } : {},
      },
    };
  };

  const marksFor = () => {
    const marks = [];
    const r = rand();
    if (r < 0.45) return undefined;
    if (r < 0.75) marks.push({ type: pick(SIMPLE_MARKS) });
    else if (r < 0.85) marks.push({ type: "highlight", attrs: { color: "#ffcc00" } });
    else if (r < 0.92) marks.push({ type: "textStyle", attrs: { color: "red" } });
    else marks.push({ type: "styled", attrs: { class: "lead" } });
    if (rand() < 0.3) marks.push({ type: pick(SIMPLE_MARKS) });
    return marks;
  };

  const inline = () => {
    const out = [];
    const count = 2 + Math.floor(rand() * 8);
    for (let i = 0; i < count; i++) {
      const r = rand();
      if (r < 0.12) {
        // Run of text nodes sharing the same link (exercises link merging)
        const l = link();
        const runLen = 1 + Math.floor(rand() * 3);
        for (let j = 0; j < runLen; j++) {
          out.push({ type: "text", text: sentence(2), marks: [l, ...(marksFor() || [])] });
        }
      } else if (r < 0.15) {
        out.push({ type: "hard_break" });
      } else if (r < 0.17) {
        out.push({ type: "emoji", attrs: { name: "smile", emoji: "😄", fallbackImage: null } });
      } else {
        const marks = marksFor();
        out.push({
          type: "text",
          text: sentence(3 + Math.floor(rand() * 10)),
          ...(marks && { marks }),
        });
      }
    }
    return out;
  };

  const paragraph = () => ({
    type: "paragraph",
    attrs: { textAlign: rand() < 0.2 ? "center" : null },
    content: inline(),
  });

  const block = () => {
    const r = rand();
    if (r < 0.55) return paragraph();
    if (r < 0.65)
      return {
        type: "heading",
        attrs: { level: 1 + Math.floor(rand() * 6), textAlign: null },
        content: [{ type: "text", text: sentence(4) }],
      };
    if (r < 0.75) {
      const ordered = rand() < 0.5;
      return {
        type: ordered ? "ordered_list" : "bullet_list",
        ...(ordered && { attrs: { order: rand() < 0.5 ? 1 : 3 } }),
        content: Array.from({ length: 2 + Math.floor(rand() * 4) }, () => ({
          type: "list_item",
          content: [paragraph()],
        })),
      };
    }
    if (r < 0.8) return { type: "blockquote", content: [paragraph()] };
    if (r < 0.85)
      return {
        type: "code_block",
        attrs: { class: "language-js" },
        content: [{ type: "text", text: "const a = 1 < 2 && 'x';\nconsole.log(a);" }],
      };
    if (r < 0.88) return { type: "horizontal_rule" };
    if (r < 0.94)
      return {
        type: "image",
        attrs: {
          id: 1,
          src: "https://a.storyblok.com/f/39898/3310x2192/e4ec08624e/demo.jpeg",
          alt: "Demo",
          title: "Demo image",
          source: "",
          copyright: "",
          meta_data: {},
        },
      };
    const cols = 2 + Math.floor(rand() * 3);
    const cell = (type) => ({
      type,
      attrs: {
        colspan: 1,
        rowspan: 1,
        colwidth: rand() < 0.3 ? [120] : null,
        ...(type === "tableCell" && { backgroundColor: rand() < 0.3 ? "#eee" : null }),
      },
      content: [paragraph()],
    });
    return {
      type: "table",
      content: [
        { type: "tableRow", content: Array.from({ length: cols }, () => cell("tableHeader")) },
        ...Array.from({ length: 2 + Math.floor(rand() * 3) }, () => ({
          type: "tableRow",
          content: Array.from({ length: cols }, () => cell("tableCell")),
        })),
      ],
    };
  };

  return { type: "doc", content: Array.from({ length: blocks }, block) };
}

/** Docs of several sizes, from a short teaser to a long article. */
export const docs = {
  small: generateDoc({ seed: 7, blocks: 5 }),
  medium: generateDoc({ seed: 11, blocks: 50 }),
  large: generateDoc({ seed: 42, blocks: 500 }),
};
