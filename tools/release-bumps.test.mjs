import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { getBump, getLatestTag, toSpecifier } from "./release-bumps.mjs";

const OWN_FILE = "packages/js/src/index.ts";
const ownFiles = new Set([OWN_FILE]);
const nonProjectFiles = new Set(["pnpm-lock.yaml"]);

function commit(type, scope, affectedFiles, isBreaking = false) {
  return { type, scope, affectedFiles, isBreaking };
}

function bumpFor(...commits) {
  return getBump(commits, ownFiles, nonProjectFiles);
}

describe("getBump", () => {
  it("counts a commit touching the project's own files, whatever its scope", () => {
    assert.equal(bumpFor(commit("fix", "cli", [OWN_FILE])), "patch");
  });

  it("ignores a commit touching only other projects' files", () => {
    assert.equal(bumpFor(commit("feat", "react", ["packages/react/src/index.ts"])), null);
  });

  it("counts an unscoped commit touching files outside any project", () => {
    assert.equal(bumpFor(commit("feat", "", ["pnpm-lock.yaml"])), "minor");
  });

  it("ignores a scoped commit touching only files outside any project", () => {
    assert.equal(bumpFor(commit("feat", "react", ["pnpm-lock.yaml"])), null);
  });

  it("bumps the major version for a breaking change of any type", () => {
    assert.equal(bumpFor(commit("chore", "js", [OWN_FILE], true)), "major");
  });

  it("uses the highest bump across commits", () => {
    assert.equal(
      bumpFor(
        commit("fix", "js", [OWN_FILE]),
        commit("feat", "js", [OWN_FILE]),
        commit("chore", "js", [OWN_FILE]),
      ),
      "minor",
    );
  });

  it("returns null without releasable commits", () => {
    assert.equal(bumpFor(), null);
    assert.equal(
      bumpFor(commit("chore", "js", [OWN_FILE]), commit("revert", "js", [OWN_FILE])),
      null,
    );
  });
});

describe("toSpecifier", () => {
  it("keeps the bump for a stable version without a preid", () => {
    assert.equal(toSpecifier("1.2.0", "minor"), "minor");
  });

  it("makes the bump a prerelease bump with a preid", () => {
    assert.equal(toSpecifier("1.2.0", "minor", "beta"), "preminor");
  });

  it("bumps a prerelease version as a prerelease", () => {
    assert.equal(toSpecifier("2.0.0-alpha.3", "major"), "prerelease");
    assert.equal(toSpecifier("2.0.0-alpha.3", "patch", "alpha"), "prerelease");
  });
});

describe("getLatestTag", () => {
  // Calls into Nx's tag lookup, so a change to its signature fails here.
  it("resolves the latest release tag with Nx's lookup", async () => {
    const latest = await getLatestTag("foo", undefined, async () => ["foo@1.2.0", "foo@1.1.0"]);
    assert.deepEqual(latest, { tag: "foo@1.2.0", extractedVersion: "1.2.0" });
  });

  it("returns null without a matching tag", async () => {
    assert.equal(await getLatestTag("foo", undefined, async () => ["bar@1.0.0"]), null);
  });
});
