// Differential check: runs the same corpus through two builds and asserts that
// every output is byte-identical.
//
//   node bench/golden.mjs <baseline-dist> [candidate-dist=dist]
//
// Covers renderRichText (plain, custom renderers, image optimization), the
// exported helpers, normalizeNodes with keys, and the HTML/Markdown parsers.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { docs, generateDoc } from "./corpus.mjs";

const [baselineDir, candidateDir = "dist"] = process.argv.slice(2);
if (!baselineDir) {
  console.error("usage: node bench/golden.mjs <baseline-dist> [candidate-dist]");
  process.exit(2);
}

const load = async (dir) => {
  const url = (f) => pathToFileURL(resolve(dir, f)).href;
  // Some test-utils fixtures pick values with Math.random(); seed it while they
  // evaluate so both builds see the same inputs.
  const random = Math.random;
  let s = 1;
  Math.random = () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
  try {
    return {
      core: await import(url("index.mjs")),
      html: await import(url("html-parser.mjs")),
      md: await import(url("markdown-parser.mjs")),
      fixtures: await import(url("test-utils.mjs")),
    };
  } finally {
    Math.random = random;
  }
};

const customRenderers = {
  heading: ({ attrs, children }) => `<h${attrs.level} class="x">${children}</h${attrs.level}>`,
  link: ({ attrs, children }) => `<a data-href="${attrs.href}">${children}</a>`,
  bold: ({ children }) => `<b>${children}</b>`,
  emoji: ({ attrs }) => `[${attrs.name}]`,
  blok: ({ attrs }) => `<div data-blok="${attrs.id}"></div>`,
};

const imageOptions = [
  true,
  { width: 800, height: 600, loading: "lazy", class: "img" },
  { filters: { blur: 5, quality: 80, format: "webp", grayscale: true, rotate: 90, fill: "red" } },
  { srcset: [320, [640, 480]], sizes: ["(max-width: 600px) 100vw", "50vw"] },
];

const markdownSamples = [
  "# Title\n\nSome **bold** and _italic_ text with a [link](https://example.com).",
  "- one\n- two\n  - nested\n\n1. first\n2. second",
  "> quote\n\n```js\nconst a = 1;\n```\n\n---\n\n![img](https://a.storyblok.com/x.png)",
  "| a | b |\n|---|---|\n| 1 | 2 |\n\nline one\nline two ~~strike~~ `code`",
];

const htmlSamples = [
  '<p>Hi <span data-emoji="🚀" data-name="rocket">🚀</span> there</p>',
  '<p><img data-emoji="😄" data-name="smile" src="https://cdn.example.com/smile.png"></p>',
  '<p style="text-align:center">x <span style="color: red">red</span> <span class="lead">styled</span></p>',
  '<table><tr><th>h</th></tr><tr><td style="background-color:#eee" colwidth="100">c</td></tr></table>',
  '<p><a href="/x" data-linktype="story" data-uuid="u" target="_blank" data-foo="bar">l</a> <span id="anchor">a</span></p>',
  '<div data-blok data-id="b1">blok</div><ol start="3"><li>x</li></ol><pre data-language="ts"><code>c</code></pre>',
  "<h3>Heading</h3><p>a<br>b <mark>hi</mark> <sub>s</sub><sup>t</sup> <u>u</u> <s>s</s></p><hr>",
];

function run({ core, html, md, fixtures }) {
  const out = [];
  const push = (label, fn) => {
    let value;
    try {
      value = fn();
    } catch (error) {
      value = `THROWS: ${error?.message}`;
    }
    out.push([label, JSON.stringify(value)]);
  };

  for (const f of fixtures.allFixtures) {
    push(`fixture:${f.title}`, () => core.renderRichText(f.input));
    push(`fixture+custom:${f.title}`, () =>
      core.renderRichText(f.input, { renderers: customRenderers }),
    );
    push(`fixture:keys:${f.title}`, () => core.normalizeNodes(f.input, true));
  }

  const seeded = Array.from({ length: 60 }, (_, i) => generateDoc({ seed: 1000 + i, blocks: 25 }));
  for (const [name, doc] of [...Object.entries(docs), ...seeded.map((d, i) => [`seed${i}`, d])]) {
    push(`render:${name}`, () => core.renderRichText(doc));
    push(`render+custom:${name}`, () => core.renderRichText(doc, { renderers: customRenderers }));
    imageOptions.forEach((opt, i) =>
      push(`render+img${i}:${name}`, () => core.renderRichText(doc, { optimizeImage: opt })),
    );
    push(`keys:${name}`, () => core.normalizeNodes(doc, true));
    push(`groups:${name}`, () =>
      doc.content.map((b) => (b.content ? core.groupLinkNodes(b.content) : null)),
    );
  }

  const nested = {
    type: "doc",
    content: [
      { type: "doc", content: docs.small.content },
      { type: "blok", attrs: { id: "b" } },
    ],
  };
  push("nested-doc", () => core.renderRichText(nested));

  // Malformed input: outputs and thrown errors must match too.
  const p = (content, attrs) => ({
    type: "paragraph",
    ...(attrs !== undefined && { attrs }),
    content,
  });
  const malformed = [
    p([{ type: "text" }]),
    p([{ type: "text", text: 42 }]),
    p([{ type: "text", text: null, marks: [{ type: "bold" }] }]),
    p([{ type: "text", text: "x" }], null),
    p([{ type: "text", text: "x", marks: [{ type: "link", attrs: null }] }]),
    p([{ type: "text", text: "x", marks: [{ type: "link" }] }]),
    p([{ type: "text", text: "x", marks: [{ type: "highlight", attrs: null }] }]),
    p([{ type: "text", text: "x" }], { style: "color: red", textAlign: "left" }),
    p([{ type: "text", text: "x" }], { toString: "a", constructor: 1, __proto__x: 2 }),
    { type: "ordered_list", attrs: null, content: [{ type: "list_item", content: [] }] },
    { type: "tableCell", attrs: { colwidth: [], colspan: "1", rowspan: 2 }, content: [] },
    { type: "image", attrs: { src: "x", alt: "<>&\"'", title: 0, id: false } },
    { type: "unknown_type", content: [p([{ type: "text", text: "kept" }])] },
  ];
  malformed.forEach((node, i) => {
    push(`malformed:${i}`, () => core.renderRichText(node));
    push(`malformed+img:${i}`, () => core.renderRichText([node], { optimizeImage: true }));
  });
  for (const [type, attrs] of [
    ["paragraph", null],
    ["link", null],
    ["ordered_list", null],
    ["paragraph", "str"],
  ]) {
    push(`processAttrs-malformed:${type}:${attrs}`, () => core.processAttrs(type, attrs));
    push(`processAttrs-malformed-map:${type}:${attrs}`, () => core.processAttrs(type, {}, null));
  }
  push("escapeAttr-via-attrs", () =>
    core.attrsToHtmlString({ a: "<\"'&>", b: 1, c: null, d: undefined, e: { x: 1 } }),
  );
  push("null", () => core.renderRichText(null));
  push("single-node", () => core.renderRichText(docs.small.content[0]));
  push("array", () => core.renderRichText(docs.small.content));

  const attrCases = [
    ["paragraph", { textAlign: "center" }],
    ["heading", { level: 2, textAlign: "" }],
    ["tableCell", { colspan: 2, rowspan: 1, colwidth: [100, 200], backgroundColor: "#fff" }],
    ["tableHeader", { colspan: 1, colwidth: [null] }],
    ["link", { href: "a@b.c", linktype: "email", custom: { "data-x": 1 } }],
    ["link", { href: "/s", linktype: "story", anchor: "top" }],
    ["image", { src: "x", meta_data: { a: 1 }, alt: 'q"uote' }],
    ["ordered_list", { order: 1 }],
    ["ordered_list", { order: 5 }],
    ["highlight", { color: "yellow" }],
    ["emoji", { name: "smile", emoji: "😄" }],
    ["blok", { id: "x", body: [{ component: "c" }] }],
    ["bold", undefined],
  ];
  for (const [type, attrs] of attrCases) {
    push(`processAttrs:${type}:${JSON.stringify(attrs)}`, () => core.processAttrs(type, attrs));
    push(`processAttrs+map:${type}:${JSON.stringify(attrs)}`, () =>
      core.processAttrs(type, attrs, { colspan: "colspan", rowspan: "rowspan" }),
    );
  }
  for (const tag of ["img", "br", "p", "hr", "div"]) {
    push(`isSelfClosing:${tag}`, () => core.isSelfClosing(tag));
  }
  push("styles", () => [
    core.styleToString({ color: "red", fontSize: "", backgroundColor: "blue" }),
    core.stringToStyle("color: red; font-size:12px; bad; :x; background-color: blue"),
  ]);

  // Parsers: hand-written HTML, Markdown, and a round trip of rendered docs.
  // The Reporter mark logs warnings for unsupported attributes; keep the
  // output quiet and compare the warnings too.
  const warn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args.join(" "));
  try {
    htmlSamples.forEach((h, i) => push(`html:${i}`, () => html.htmlToStoryblokRichtext(h)));
    markdownSamples.forEach((m, i) => push(`md:${i}`, () => md.markdownToStoryblokRichtext(m)));
    for (const [name, doc] of Object.entries(docs)) {
      if (name === "large") continue;
      push(`roundtrip:${name}`, () => html.htmlToStoryblokRichtext(core.renderRichText(doc)));
    }
  } finally {
    console.warn = warn;
  }
  out.push(["parser-warnings", JSON.stringify(warnings)]);
  return out;
}

const a = run(await load(baselineDir));
const b = run(await load(candidateDir));

let failures = 0;
if (a.length !== b.length) {
  console.error(`case count differs: ${a.length} vs ${b.length}`);
  failures++;
}
for (let i = 0; i < Math.min(a.length, b.length); i++) {
  if (a[i][0] !== b[i][0] || a[i][1] !== b[i][1]) {
    failures++;
    if (failures <= 10) {
      console.error(
        `✗ ${a[i][0]}\n  baseline:  ${a[i][1].slice(0, 300)}\n  candidate: ${b[i][1].slice(0, 300)}`,
      );
    }
  }
}
if (failures) {
  console.error(`\n${failures} of ${a.length} cases differ`);
  process.exit(1);
}
console.log(`✓ ${a.length} cases identical`);
