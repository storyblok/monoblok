import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";

import {
  channel,
  checkPage,
  fetchDocs,
  pagePath,
  parseCli,
  parseFrontmatter,
} from "./docs-fetch.mjs";

const page = (name, version) => `---
title: "@storyblok/react (Version 8.x)"
packageName: "${name}"
packageVersion: "${version}"
---

# @storyblok/react
`;

const react = { name: "@storyblok/react", version: "8.1.3" };

const setup = (pkg) => {
  const dir = mkdtempSync(join(tmpdir(), "docs-fetch-"));
  mkdirSync(join(dir, "react"));
  writeFileSync(join(dir, "react", "package.json"), JSON.stringify(pkg));
  return dir;
};

const respond =
  (body, status = 200) =>
  async () =>
    new Response(body, { status });

describe("parseFrontmatter", () => {
  test("reads quoted and plain values", () => {
    assert.deepEqual(
      parseFrontmatter('---\ntitle: "@storyblok/react"\nurl: https://x\n---\n\nBody'),
      {
        title: "@storyblok/react",
        url: "https://x",
      },
    );
  });
});

describe("pagePath", () => {
  const docs = { path: "/docs/libraries/js/react-sdk" };

  test("reads the current page for a stable release", () => {
    assert.equal(pagePath({ docs, version: "8.1.3" }), "/docs/libraries/js/react-sdk");
  });

  test("reads the major's RC page for an RC", () => {
    assert.equal(pagePath({ docs, version: "9.0.0-rc.2" }), "/docs/libraries/js/react-sdk/v9rc");
  });

  test("has no page for alpha, beta or next", () => {
    for (const version of ["9.0.0-alpha.1", "9.0.0-beta.0", "9.0.0-next.3"]) {
      assert.equal(pagePath({ docs, version }), undefined);
    }
  });

  test("channel is empty for stable versions", () => {
    assert.equal(channel("8.1.3"), undefined);
    assert.equal(channel("9.0.0-rc.2"), "rc");
  });
});

describe("checkPage", () => {
  test("passes when major.minor match", () => {
    assert.equal(checkPage(react, page("@storyblok/react", "8.1.0")), undefined);
  });

  test("fails on a new minor without docs", () => {
    assert.match(
      checkPage({ ...react, version: "8.2.0" }, page("@storyblok/react", "8.1.0")),
      /Merge the docs PR for 8\.2/,
    );
  });

  test("fails on another package's page", () => {
    assert.match(checkPage(react, page("@storyblok/vue", "8.1.0")), /Check docs\.path/);
  });

  test("passes an RC only on the exact version", () => {
    const rc = { ...react, version: "9.0.0-rc.2" };
    assert.equal(checkPage(rc, page("@storyblok/react", "9.0.0-rc.2")), undefined);
    assert.match(
      checkPage(rc, page("@storyblok/react", "9.0.0-rc.1")),
      /updates the RC page to 9\.0\.0-rc\.2/,
    );
  });

  test("fails when the .md has no version", () => {
    assert.match(checkPage(react, '---\ntitle: "x"\n---\n'), /no packageVersion/);
  });
});

describe("fetchDocs", () => {
  test("bundles the page into dist/docs", async () => {
    const dir = setup({ ...react, docs: { path: "/docs/libraries/js/react-sdk" } });
    const errors = await fetchDocs({
      packages: [react.name],
      packagesDir: dir,
      fetchImpl: respond(page(react.name, "8.1.0")),
      published: () => false,
    });
    assert.deepEqual(errors, []);
    assert.match(
      readFileSync(join(dir, "react", "dist", "docs", "reference.md"), "utf-8"),
      /packageVersion: "8\.1\.0"/,
    );
  });

  test("bundles the RC page for an RC", async () => {
    const rc = { ...react, version: "9.0.0-rc.2" };
    const dir = setup({ ...rc, docs: { path: "/docs/libraries/js/react-sdk" } });
    const urls = [];
    const errors = await fetchDocs({
      packages: [react.name],
      packagesDir: dir,
      fetchImpl: async (url) => {
        urls.push(url);
        return new Response(page(react.name, rc.version));
      },
      published: () => false,
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(urls, ["https://www.storyblok.com/docs/libraries/js/react-sdk/v9rc.md"]);
  });

  test("skips alpha and beta releases without fetching", async () => {
    const dir = setup({ ...react, version: "9.0.0-alpha.1", docs: { path: "/x" } });
    const errors = await fetchDocs({
      packages: [react.name],
      packagesDir: dir,
      fetchImpl: () => assert.fail("fetched docs for an alpha"),
      published: () => false,
    });
    assert.deepEqual(errors, []);
  });

  test("skips versions already on npm", async () => {
    const dir = setup({ ...react, docs: { path: "/x" } });
    const errors = await fetchDocs({
      packages: [react.name],
      packagesDir: dir,
      fetchImpl: respond("", 500),
      published: () => true,
    });
    assert.deepEqual(errors, []);
  });

  test("reports pages that don't load", async () => {
    const dir = setup({ ...react, docs: { path: "/x" } });
    const errors = await fetchDocs({
      packages: [react.name],
      packagesDir: dir,
      fetchImpl: respond("", 404),
      published: () => false,
    });
    assert.match(errors[0], /returned 404/);
  });

  test("ignores packages without docs.path or not in this release", async () => {
    const dir = setup(react);
    const errors = await fetchDocs({
      packages: [react.name],
      packagesDir: dir,
      fetchImpl: respond("", 500),
      published: () => false,
    });
    assert.deepEqual(errors, []);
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
    const expected = { baseUrl: "http://localhost:4321", packages: ["@storyblok/react"] };
    assert.deepEqual(
      parseCli(["@storyblok/react", "--base-url", "http://localhost:4321"]),
      expected,
    );
    assert.deepEqual(
      parseCli(["--base-url", "http://localhost:4321", "@storyblok/react"]),
      expected,
    );
  });

  test("fails when no package is given", () => {
    assert.throws(() => parseCli([]), /No packages given/);
    assert.throws(() => parseCli([""]), /No packages given/);
    assert.throws(() => parseCli(["--base-url", "http://localhost:4321"]), /No packages given/);
  });
});
