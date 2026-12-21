#!/usr/bin/env node

import { execFileSync } from "child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { fileURLToPath } from "url";
import { parseArgs } from "util";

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
 * An RC reads the major's RC page (`<docs.path>/v<major>rc`), which has to
 * document that exact RC. Alpha, beta and other prereleases have no docs page,
 * so they publish without bundled docs.
 *
 * Usage: node tools/docs-fetch.mjs <package,...> [--base-url <url>]
 */

const DEFAULT_BASE_URL = "https://www.storyblok.com";

// Patches don't change the API, so the page only has to match major.minor.
const comparable = (version) => {
  const match = /^(\d+)\.(\d+)\./.exec(version ?? "");
  return match ? `${match[1]}.${match[2]}` : undefined;
};

/** The prerelease channel, like "rc" in 9.0.0-rc.1, or nothing for a stable version. */
export const channel = (version) => /^\d+\.\d+\.\d+-([0-9A-Za-z]+)/.exec(version ?? "")?.[1];

/** The docs page for this release, or nothing when the release has no docs page. */
export function pagePath(pkg) {
  const pre = channel(pkg.version);
  if (!pre) {
    return pkg.docs.path;
  }
  if (pre === "rc") {
    return `${pkg.docs.path}/v${pkg.version.split(".")[0]}rc`;
  }
}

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
  if (channel(pkg.version)) {
    if (packageVersion !== pkg.version) {
      return `The RC page documents ${packageVersion}, but this release is ${pkg.version}. Merge the docs PR that updates the RC page to ${pkg.version}, then publish again.`;
    }
    return;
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

    const path = pagePath(pkg);
    if (!path) {
      process.stdout.write(
        `${pkg.name}@${pkg.version}: skipped, ${channel(pkg.version)} releases have no docs page\n`,
      );
      continue;
    }

    const url = `${baseUrl}${path}.md`;
    const response = await fetchImpl(url);
    if (!response.ok) {
      const hint = channel(pkg.version) ? " An RC needs an RC page on the docs platform." : "";
      errors.push(`${pkg.name}: ${url} returned ${response.status}.${hint}`);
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

/** Reads `<package,...> [--base-url <url>]`, as the publish workflow passes them. */
export function parseCli(args) {
  const { values, positionals } = parseArgs({
    args,
    options: { "base-url": { type: "string" } },
    allowPositionals: true,
  });
  const packages = (positionals[0] ?? "").split(",").filter(Boolean);
  // The workflow skips this step when there's nothing to publish, so an empty list means the
  // arguments got lost. Fail instead of passing without checking anything.
  if (!packages.length) {
    throw new Error("No packages given. Usage: docs-fetch.mjs <package,...> [--base-url <url>]");
  }
  return { baseUrl: values["base-url"], packages };
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  let cli;
  try {
    cli = parseCli(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`::error::${error.message}\n`);
    process.exit(1);
  }
  const { baseUrl, packages } = cli;
  const errors = await fetchDocs({ baseUrl, packages });
  for (const error of errors) {
    process.stderr.write(`::error::${error}\n`);
  }
  process.exit(errors.length ? 1 : 0);
}
