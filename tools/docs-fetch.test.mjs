import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { channel, checkPage, fetchDocs, pagePath, parseCli } from "./docs-fetch.mjs";

const SCRIPT = fileURLToPath(new URL("docs-fetch.mjs", import.meta.url));

const docs = { path: "/docs/libraries/js/react-sdk" };
const react = { name: "@storyblok/react", version: "8.1.3", docs };
const rc = { ...react, version: "9.0.0-rc.2" };

const page = (name, version) => `---
title: "@storyblok/react (Version 8.x)"
packageName: "${name}"
packageVersion: "${version}"
---

# @storyblok/react
`;

/** Writes each package to a temporary packages directory. */
const setup = (...pkgs) => {
  const packagesDir = mkdtempSync(join(tmpdir(), "docs-fetch-"));
  for (const pkg of pkgs) {
    const dir = join(packagesDir, pkg.name.split("/")[1]);
    mkdirSync(dir);
    writeFileSync(join(dir, "package.json"), JSON.stringify(pkg));
  }
  return packagesDir;
};

const respond =
  (body, status = 200) =>
  async () =>
    new Response(body, { status });

const neverFetch = () => assert.fail("fetched a page");

/** Runs fetchDocs for `pkgs`, none of them on npm yet. */
const run = (pkgs, fetchImpl, options) =>
  fetchDocs({
    packages: pkgs.map(({ name }) => name),
    packagesDir: setup(...pkgs),
    fetchImpl,
    published: () => false,
    ...options,
  });

describe("channel", () => {
  test("is empty for stable versions", () => {
    assert.equal(channel("8.1.3"), undefined);
    assert.equal(channel("9.0.0-rc.2"), "rc");
  });
});

describe("pagePath", () => {
  test("reads the current page for a stable release", () => {
    assert.equal(pagePath(react), "/docs/libraries/js/react-sdk");
  });

  test("reads the major's RC page for an RC", () => {
    assert.equal(pagePath(rc), "/docs/libraries/js/react-sdk/v9rc");
  });

  test("has no page for alpha, beta or next", () => {
    for (const version of ["9.0.0-alpha.1", "9.0.0-beta.0", "9.0.0-next.3"]) {
      assert.equal(pagePath({ docs, version }), undefined);
    }
  });
});

describe("checkPage", () => {
  test("passes when major.minor match", () => {
    checkPage(react, page(react.name, "8.1.0"));
  });

  test("fails on a new minor without docs", () => {
    assert.throws(
      () => checkPage({ ...react, version: "8.2.0" }, page(react.name, "8.1.0")),
      /Merge the docs PR for 8\.2/,
    );
  });

  test("fails on another package's page", () => {
    assert.throws(() => checkPage(react, page("@storyblok/vue", "8.1.0")), /Check docs\.path/);
  });

  test("passes an RC only on the exact version", () => {
    checkPage(rc, page(rc.name, "9.0.0-rc.2"));
    assert.throws(
      () => checkPage(rc, page(rc.name, "9.0.0-rc.1")),
      /updates the RC page to 9\.0\.0-rc\.2/,
    );
  });

  test("fails when the .md has no version or no frontmatter", () => {
    assert.throws(() => checkPage(react, '---\ntitle: "x"\n---\n'), /no packageVersion/);
    assert.throws(() => checkPage(react, "# @storyblok/react\n"), /no packageVersion/);
  });
});

describe("fetchDocs", () => {
  test("bundles the page into dist/docs", async () => {
    const packagesDir = setup(react);
    const markdown = page(react.name, "8.1.0");
    assert.deepEqual(await run([react], respond(markdown), { packagesDir }), []);
    assert.equal(
      readFileSync(join(packagesDir, "react", "dist", "docs", "reference.md"), "utf-8"),
      markdown,
    );
  });

  test("bundles the RC page for an RC", async () => {
    const urls = [];
    const errors = await run([rc], async (url) => {
      urls.push(url);
      return new Response(page(rc.name, rc.version));
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(urls, ["https://www.storyblok.com/docs/libraries/js/react-sdk/v9rc.md"]);
  });

  test("skips alpha and beta releases without fetching", async () => {
    assert.deepEqual(await run([{ ...react, version: "9.0.0-alpha.1" }], neverFetch), []);
  });

  test("skips versions already on npm", async () => {
    assert.deepEqual(await run([react], neverFetch, { published: () => true }), []);
  });

  test("skips packages without docs.path or not in this release", async () => {
    assert.deepEqual(await run([{ ...react, docs: undefined }], neverFetch), []);
    assert.deepEqual(await run([react], neverFetch, { packages: ["@storyblok/vue"] }), []);
  });

  test("reports every package that fails and still bundles the rest", async () => {
    const pkgs = ["astro", "react", "svelte", "vue"].map((name) => ({
      name: `@storyblok/${name}`,
      version: "8.1.3",
      docs: { path: `/${name}` },
    }));
    const pages = {
      astro: respond("", 404),
      react: respond(page("@storyblok/react", "8.1.0")),
      svelte: respond("---\ntitle: [\n---\n"),
      vue: async () => {
        throw new Error("fetch failed");
      },
    };
    const packagesDir = setup(...pkgs);
    const errors = await run(pkgs, (url) => pages[/(\w+)\.md$/.exec(url)[1]](), { packagesDir });

    assert.equal(errors.length, 3);
    assert.match(errors[0], /^@storyblok\/astro: .* returned 404/);
    assert.match(errors[1], /^@storyblok\/svelte: /);
    assert.match(errors[2], /^@storyblok\/vue: fetch failed/);
    assert.ok(existsSync(join(packagesDir, "react", "dist", "docs", "reference.md")));
    assert.ok(!existsSync(join(packagesDir, "astro", "dist")));
  });
});

describe("parseCli", () => {
  test("reads the package list as the publish workflow passes it", () => {
    assert.deepEqual(parseCli(["@storyblok/react,@storyblok/astro"]), {
      baseUrl: undefined,
      packages: ["@storyblok/react", "@storyblok/astro"],
    });
  });

  test("reads --base-url before or after the package list", () => {
    const url = "http://localhost:4321";
    const expected = { baseUrl: url, packages: ["@storyblok/react"] };
    assert.deepEqual(parseCli(["@storyblok/react", "--base-url", url]), expected);
    assert.deepEqual(parseCli(["--base-url", url, "@storyblok/react"]), expected);
  });

  test("fails when no package is given", () => {
    for (const args of [[], [""], ["--base-url", "http://localhost:4321"]]) {
      assert.throws(() => parseCli(args), /No packages given/);
    }
  });
});

describe("the script", () => {
  const runScript = (args, cwd) =>
    spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: "utf-8" });

  test("exits 1 with an annotation when the package list is empty", () => {
    const { status, stderr } = runScript([""]);
    assert.equal(status, 1);
    assert.match(stderr, /^::error::No packages given/);
  });

  test("exits 1 when a new release's page can't be read", () => {
    const cwd = mkdtempSync(join(tmpdir(), "docs-fetch-cli-"));
    const demo = { name: "@storyblok/docs-fetch-demo", version: "1.0.0", docs: { path: "/demo" } };
    mkdirSync(join(cwd, "packages", "demo"), { recursive: true });
    writeFileSync(join(cwd, "packages", "demo", "package.json"), JSON.stringify(demo));

    // Port 9 refuses connections, so the page never loads.
    const { status, stderr } = runScript([demo.name, "--base-url", "http://127.0.0.1:9"], cwd);
    assert.equal(status, 1);
    assert.match(stderr, /::error::@storyblok\/docs-fetch-demo: /);
  });
});
