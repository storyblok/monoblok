#!/usr/bin/env node

import { readdirSync, readFileSync } from "fs";
import { join } from "path";
import { fileURLToPath } from "url";

export const PRERELEASE_BRANCHES = ["alpha", "beta", "next", "rc"];
export const VERSION_PLANS_DIR = ".nx/version-plans";

/**
 * Reads the bumps from the front matter of every version plan.
 * A plan looks like:
 *
 *   ---
 *   '@storyblok/react': patch
 *   storyblok: minor
 *   ---
 *
 *   Changelog text.
 *
 * Returns `[{ file, project, bump }]`.
 */
export function readVersionPlanBumps(dir = VERSION_PLANS_DIR) {
  let files;
  try {
    files = readdirSync(dir).filter((f) => f.endsWith(".md"));
  } catch {
    return [];
  }

  const bumps = [];
  for (const file of files.toSorted()) {
    const content = readFileSync(join(dir, file), "utf-8");
    const frontMatter = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!frontMatter) {
      continue;
    }
    for (const line of frontMatter[1].split(/\r?\n/)) {
      const entry = line.match(/^\s*(['"]?)(.+?)\1\s*:\s*(['"]?)([\w-]+)\3\s*$/);
      if (entry) {
        bumps.push({ file: join(dir, file), project: entry[2], bump: entry[4] });
      }
    }
  }
  return bumps;
}

/**
 * nx does not combine `--preid` with a version plan's bump: on `rc`, a `patch`
 * plan produces a stable `8.0.1`, and on a prerelease version it graduates it
 * (`8.0.0-rc.2` -> `8.0.0`). So plans on a prerelease branch must use a `pre*`
 * bump, and plans on any other branch must not.
 *
 * Returns the plan entries that do not fit the branch.
 */
export function findMismatchedBumps(branch, bumps = readVersionPlanBumps()) {
  const isPrereleaseBranch = PRERELEASE_BRANCHES.includes(branch);
  return bumps.filter(({ bump }) => bump.startsWith("pre") !== isPrereleaseBranch);
}

export function describeMismatches(branch, mismatches) {
  const isPrereleaseBranch = PRERELEASE_BRANCHES.includes(branch);
  const expected = isPrereleaseBranch
    ? `a prerelease bump (prerelease, prepatch, preminor or premajor) on "${branch}"`
    : `a stable bump (patch, minor or major) on "${branch}"`;
  const lines = mismatches.map(
    ({ file, project, bump }) => `  - ${file}: ${project} is "${bump}", expected ${expected}`,
  );
  return [`Version plans do not match the release branch:`, ...lines].join("\n");
}

// CLI: `node tools/version-plans-guard.mjs <branch>` exits 1 when a plan's bump
// does not fit the branch. Used by tools/release.mjs and .github/workflows/ci.yaml.
if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const branch = process.argv[2];
  if (!branch) {
    process.stderr.write("Usage: node tools/version-plans-guard.mjs <branch>\n");
    process.exit(1);
  }
  const mismatches = findMismatchedBumps(branch);
  if (mismatches.length > 0) {
    process.stderr.write(`${describeMismatches(branch, mismatches)}\n`);
    process.exit(1);
  }
  process.stdout.write(`Version plans fit "${branch}".\n`);
}
