#!/usr/bin/env node

import { execFileSync } from "child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { fileURLToPath } from "url";
import { parseArgs } from "util";

import frontMatter from "front-matter";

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

const log = (message) => process.stdout.write(`${message}\n`);
// GitHub ends an annotation at the first line break unless it's escaped.
const logError = (message) => process.stderr.write(`::error::${message.replaceAll("\n", "%0A")}\n`);

/** "8.1" for 8.1.3. Patches don't change the API, so stable pages only have to match this. */
const majorMinor = (version) => /^\d+\.\d+(?=\.)/.exec(version)?.[0];

/** The prerelease channel, like "rc" in 9.0.0-rc.1, or nothing for a stable version. */
export const channel = (version) => /^\d+\.\d+\.\d+-([0-9A-Za-z]+)/.exec(version)?.[1];

/** The docs page for this release, or nothing when the release has no docs page. */
export function pagePath({ docs, version }) {
  switch (channel(version)) {
    case undefined:
      return docs.path;
    case "rc":
      return `${docs.path}/v${version.split(".")[0]}rc`;
  }
}

/** Throws when the page can't ship with this release. */
export function checkPage({ name, version }, markdown) {
  const { packageName, packageVersion } = frontMatter(markdown).attributes;

  if (!packageVersion) {
    throw new Error("The page's .md has no packageVersion. Add it to the page's frontmatter.");
  }
  if (packageName !== name) {
    throw new Error(`The page documents ${packageName}, not ${name}. Check docs.path.`);
  }

  const isRc = channel(version) === "rc";
  const matches = isRc
    ? packageVersion === version
    : majorMinor(packageVersion) === majorMinor(version);
  if (!matches) {
    const docsPr = isRc ? `that updates the RC page to ${version}` : `for ${majorMinor(version)}`;
    throw new Error(
      `The page documents ${packageVersion}, but this release is ${version}. Merge the docs PR ${docsPr}, then publish again.`,
    );
  }
}

function isPublished({ name, version }) {
  try {
    const found = execFileSync("npm", ["view", `${name}@${version}`, "version"], {
      encoding: "utf-8",
    });
    return found.trim() === version;
  } catch {
    return false;
  }
}

const readPackages = (packagesDir) =>
  readdirSync(packagesDir)
    .toSorted()
    .map((entry) => join(packagesDir, entry))
    .filter((dir) => existsSync(join(dir, "package.json")))
    .map((dir) => ({ dir, pkg: JSON.parse(readFileSync(join(dir, "package.json"), "utf-8")) }));

async function bundlePage({ dir, pkg }, { baseUrl, fetchImpl }) {
  const release = `${pkg.name}@${pkg.version}`;
  const path = pagePath(pkg);
  if (!path) {
    log(`${release}: skipped, ${channel(pkg.version)} releases have no docs page`);
    return;
  }

  const url = `${baseUrl}${path}.md`;
  const response = await fetchImpl(url);
  if (!response.ok) {
    const hint = channel(pkg.version) ? " An RC needs an RC page on the docs platform." : "";
    throw new Error(`${url} returned ${response.status}.${hint}`);
  }

  const markdown = await response.text();
  checkPage(pkg, markdown);

  const outDir = join(dir, "dist", "docs");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "reference.md"), markdown);
  log(`${release}: bundled ${url}`);
}

/** Bundles the docs of every new release in `packages`, and returns what went wrong. */
export async function fetchDocs({
  packages,
  baseUrl = DEFAULT_BASE_URL,
  packagesDir = "packages",
  fetchImpl = fetch,
  published = isPublished,
}) {
  // On main the publish step re-runs for every package and skips what's on npm, so only check
  // new versions.
  const releases = readPackages(packagesDir).filter(
    ({ pkg }) => pkg.docs?.path && packages.includes(pkg.name) && !published(pkg),
  );
  const results = await Promise.allSettled(
    releases.map((release) => bundlePage(release, { baseUrl, fetchImpl })),
  );

  return results.flatMap(({ reason }, i) =>
    reason ? [`${releases[i].pkg.name}: ${reason.message}`] : [],
  );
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
  try {
    const errors = await fetchDocs(parseCli(process.argv.slice(2)));
    errors.forEach(logError);
    process.exitCode = errors.length ? 1 : 0;
  } catch (error) {
    logError(error.message);
    process.exitCode = 1;
  }
}
