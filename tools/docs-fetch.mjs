#!/usr/bin/env node

import { execFileSync } from "child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { fileURLToPath } from "url";

/**
 * Bundles each package's reference page from storyblok.com/docs into the
 * package, so agents read the docs for the installed version from
 * `node_modules/<pkg>/dist/docs/reference.md`.
 *
 * The docs platform is the source. A package opts in with a `docs.path` in its
 * package.json, the page's path on the docs site:
 *
 *   "docs": { "path": "/docs/libraries/js/react-sdk" }
 *
 * The page's `.md` names the version it documents in its frontmatter
 * (`packageName`, `packageVersion`). The publish fails when that doesn't match
 * the version being published, so a release can't ship docs for an older
 * minor: merge the docs PR first, then publish.
 *
 * Usage: node tools/docs-fetch.mjs <package,...> [--base-url <url>]
 */

const DEFAULT_BASE_URL = "https://www.storyblok.com";

// Patches don't change the API, so the page only has to match major.minor.
const comparable = (version) => {
  const match = /^(\d+)\.(\d+)\./.exec(version ?? "");
  return match ? `${match[1]}.${match[2]}` : undefined;
};

export function parseFrontmatter(markdown) {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(markdown);
  if (!match) {
    return {};
  }

  const data = {};
  for (const line of match[1].split("\n")) {
    const field = /^(\w+):\s*(.*)$/.exec(line);
    if (!field) {
      continue;
    }
    const [, key, raw] = field;
    try {
      data[key] = raw.startsWith('"') ? JSON.parse(raw) : raw;
    } catch {
      data[key] = raw;
    }
  }
  return data;
}

/** Returns why the page can't ship with this release, or nothing if it can. */
export function checkPage(pkg, markdown) {
  const { packageName, packageVersion } = parseFrontmatter(markdown);

  if (!packageVersion) {
    return "The page's .md has no packageVersion. Is the docs platform deployed with package versions in the .md frontmatter?";
  }
  if (packageName !== pkg.name) {
    return `The page documents ${packageName}, not ${pkg.name}. Check docs.path.`;
  }
  if (comparable(packageVersion) !== comparable(pkg.version)) {
    return `The page documents ${packageVersion}, but this release is ${pkg.version}. Merge the docs PR for ${comparable(pkg.version)}, then publish again.`;
  }
}

const isPublished = (name, version) => {
  try {
    return (
      execFileSync("npm", ["view", `${name}@${version}`, "version"], {
        encoding: "utf-8",
      }).trim() === version
    );
  } catch {
    return false;
  }
};

export async function fetchDocs({
  packages,
  baseUrl = DEFAULT_BASE_URL,
  packagesDir = "packages",
  fetchImpl = fetch,
  published = isPublished,
}) {
  const errors = [];

  for (const entry of readdirSync(packagesDir).toSorted()) {
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(join(packagesDir, entry, "package.json"), "utf-8"));
    } catch {
      continue;
    }

    if (!pkg.docs?.path || !packages.includes(pkg.name)) {
      continue;
    }
    // On main the publish step re-runs for every package and skips what's on npm, so only check new versions.
    if (published(pkg.name, pkg.version)) {
      continue;
    }

    const url = `${baseUrl}${pkg.docs.path}.md`;
    const response = await fetchImpl(url);
    if (!response.ok) {
      errors.push(`${pkg.name}: ${url} returned ${response.status}.`);
      continue;
    }

    const markdown = await response.text();
    const problem = checkPage(pkg, markdown);
    if (problem) {
      errors.push(`${pkg.name}: ${problem}`);
      continue;
    }

    const outDir = join(packagesDir, entry, "dist", "docs");
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "reference.md"), markdown);
    process.stdout.write(`${pkg.name}@${pkg.version}: bundled ${url}\n`);
  }

  return errors;
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const baseUrlIndex = args.indexOf("--base-url");
  const baseUrl = baseUrlIndex === -1 ? undefined : args[baseUrlIndex + 1];
  const packages = (args.find((arg, i) => !arg.startsWith("--") && i !== baseUrlIndex + 1) ?? "")
    .split(",")
    .filter(Boolean);

  const errors = await fetchDocs({ baseUrl, packages });
  for (const error of errors) {
    process.stderr.write(`::error::${error}\n`);
  }
  process.exit(errors.length ? 1 : 0);
}
