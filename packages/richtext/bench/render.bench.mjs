// Throughput benchmark for renderRichText and the parsers.
//
//   node bench/render.bench.mjs [dist...]
//
// With several dist folders, the builds are measured interleaved in the same
// process (round-robin, median of rounds) so their numbers are comparable.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { docs } from "./corpus.mjs";

const dirs = process.argv.slice(2);
if (!dirs.length) dirs.push("dist");

const builds = [];
for (const dir of dirs) {
  const url = (f) => pathToFileURL(resolve(dir, f)).href;
  builds.push({
    name: dir,
    core: await import(url("index.mjs")),
    html: await import(url("html-parser.mjs")),
  });
}

const htmlInput = builds[0].core.renderRichText(docs.medium);
const customRenderers = {
  heading: ({ attrs, children }) => `<h${attrs.level}>${children}</h${attrs.level}>`,
  bold: ({ children }) => `<b>${children}</b>`,
};

const cases = [
  ["render small (5 blocks)", (b) => b.core.renderRichText(docs.small)],
  ["render medium (50 blocks)", (b) => b.core.renderRichText(docs.medium)],
  ["render large (500 blocks)", (b) => b.core.renderRichText(docs.large)],
  [
    "render medium + custom renderers",
    (b) => b.core.renderRichText(docs.medium, { renderers: customRenderers }),
  ],
  [
    "render medium + optimizeImage",
    (b) => b.core.renderRichText(docs.medium, { optimizeImage: { width: 800, loading: "lazy" } }),
  ],
  ["normalizeNodes large + keys", (b) => b.core.normalizeNodes(docs.large, true)],
  ["htmlToStoryblokRichtext medium", (b) => b.html.htmlToStoryblokRichtext(htmlInput)],
];

const ROUNDS = Number(process.env.ROUNDS ?? 7);
const ROUND_MS = Number(process.env.ROUND_MS ?? 300);

function measure(fn) {
  const start = performance.now();
  let n = 0;
  let elapsed = 0;
  while (elapsed < ROUND_MS) {
    for (let i = 0; i < 10; i++) fn();
    n += 10;
    elapsed = performance.now() - start;
  }
  return (n / elapsed) * 1000;
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const fmt = (x) => (x >= 1000 ? `${(x / 1000).toFixed(1)}k` : x.toFixed(0));

// Parser warnings (Reporter mark) would flood the output.
console.warn = () => {};

const rows = [];
for (const [label, fn] of cases) {
  const samples = builds.map(() => []);
  builds.forEach((b) => measure(() => fn(b))); // warm-up
  for (let r = 0; r < ROUNDS; r++) {
    builds.forEach((b, i) => samples[i].push(measure(() => fn(b))));
  }
  const ops = samples.map(median);
  const row = { case: label };
  builds.forEach((b, i) => (row[b.name] = `${fmt(ops[i])} ops/s`));
  if (builds.length > 1) row.speedup = `${(ops.at(-1) / ops[0]).toFixed(2)}x`;
  rows.push(row);
}
console.table(rows);
