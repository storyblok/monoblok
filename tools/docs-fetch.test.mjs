import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";

import { checkPage, fetchDocs, parseFrontmatter } from "./docs-fetch.mjs";

const page = (name, version) => `---
title: "@storyblok/react (Version 8.x)"
packageName: "${name}"
packageVersion: "${version}"
---

# @storyblok/react
`;

const react = { name: "@storyblok/react", version: "8.1.3" };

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

  test("fails when the .md has no version", () => {
    assert.match(checkPage(react, '---\ntitle: "x"\n---\n'), /no packageVersion/);
  });
});

describe("fetchDocs", () => {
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
