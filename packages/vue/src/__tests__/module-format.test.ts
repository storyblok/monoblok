import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

// Version 12 ships ESM only (ADR-0038). The ESM checks guard against
// https://github.com/storyblok/monoblok/issues/437, where "type":"module"
// caused dist files to be misidentified.
//
// Runs post-build (nx task graph ensures build → test order).
// Reads export paths from package.json so the test stays correct after
// a restructure.

const pkgRoot = resolve(__dirname, "../..");
const pkg = JSON.parse(readFileSync(resolve(pkgRoot, "package.json"), "utf8"));

const esmEntry = resolve(pkgRoot, pkg.exports["."].import);

describe("module format: CommonJS", () => {
  it("should not offer a CommonJS entry", () => {
    expect(pkg.exports["."].require).toBeUndefined();
    expect(pkg.main).toBeUndefined();
  });
});

describe("module format: import() (ESM)", () => {
  it("should load without throwing", async () => {
    await expect(import(pathToFileURL(esmEntry).href)).resolves.toBeDefined();
  });

  it("should export createStoryblok as a function", async () => {
    const mod = await import(pathToFileURL(esmEntry).href);
    expect(typeof mod.createStoryblok).toBe("function");
  });
});
