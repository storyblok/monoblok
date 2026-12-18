import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "pathe";
import { describe, expect, it } from "vitest";

// Runs post-build (nx task graph ensures build → test order).
//
// The package is ESM only (ADR-0024). CommonJS consumers load it with
// `require(esm)`, which works as long as the package has no top-level await.

const pkgRoot = resolve(__dirname, "..");
const pkg = JSON.parse(readFileSync(resolve(pkgRoot, "package.json"), "utf8"));
const esmEntry = resolve(pkgRoot, pkg.exports["."].import);

describe("module format", () => {
  it("should ship no CommonJS build", () => {
    expect(pkg.exports["."]).not.toHaveProperty("require");
    expect(pkg).not.toHaveProperty("main");
    expect(pkg.types).toMatch(/\.d\.mts$/);
  });

  it("should export storyblokInit from import()", async () => {
    const mod = await import(pathToFileURL(esmEntry).href);
    expect(typeof mod.storyblokInit).toBe("function");
  });

  it("should create a client when loaded with require(esm)", () => {
    const require = createRequire(resolve(pkgRoot, "package.json"));
    const mod = require("@storyblok/js");
    const { storyblokApi } = mod.storyblokInit({ accessToken: "x", use: [mod.apiPlugin] });
    expect(typeof storyblokApi.stories.get).toBe("function");
  });
});
