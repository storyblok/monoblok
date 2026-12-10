import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

// Runs post-build (nx task graph ensures build → test order). Reads the entry
// from package.json, so the test follows any change to `exports`.
//
// The package is ESM only (ADR-0024). CommonJS consumers load it with
// `require(esm)`, which works as long as the package has no top-level await.

const pkgRoot = resolve(__dirname, "../..");
const pkg = JSON.parse(readFileSync(resolve(pkgRoot, "package.json"), "utf8"));
const esmEntry = resolve(pkgRoot, pkg.exports["."].import);

describe("module format", () => {
  it("should ship no CommonJS build", () => {
    expect(pkg.exports["."]).not.toHaveProperty("require");
    expect(pkg).not.toHaveProperty("main");
    expect(pkg.types).toMatch(/\.d\.mts$/);
  });

  it("should export StoryblokVue from import()", async () => {
    const mod = await import(pathToFileURL(esmEntry).href);
    expect(mod.StoryblokVue).toBeDefined();
    expect(typeof mod.useStoryblok).toBe("function");
  });

  it("should resolve the package name with require(esm)", () => {
    // Resolve from the package root, so Node applies this package's `exports`.
    const require = createRequire(resolve(pkgRoot, "package.json"));
    expect(require.resolve("@storyblok/vue")).toBe(esmEntry);
    const mod = require("@storyblok/vue");
    expect(mod.StoryblokVue).toBeDefined();
  });
});
