import { readFileSync } from "fs";
import { join } from "path";

import {
  getFirstGitCommit,
  getGitDiff,
  getLatestGitTagForPattern,
  gitCommit,
  parseCommits,
} from "nx/src/command-line/release/utils/git.js";
import { RepoGitTags } from "nx/src/command-line/release/utils/repository-git-tags.js";
import { readNxJson } from "nx/src/config/nx-json.js";
import { createProjectGraphAsync } from "nx/src/devkit-exports.js";
import { createFileMapUsingProjectGraph } from "nx/src/project-graph/file-map-utils.js";
import { releaseChangelog, releaseVersion } from "nx/release";

// Nx 22 counts a commit for every project it affects through the project
// graph, so we derive the version bumps with Nx 21's rules and pass them to Nx
// as explicit specifiers. The internal Nx imports keep commit parsing and
// release tag resolution identical to Nx's own. See ADR-0047.
// @todo Remove once Nx can version a project from only the commits that touch
// its own files (see https://github.com/nrwl/nx/issues/34211).

const BUMPS = ["patch", "minor", "major"];

/**
 * Nx 21's bump for one project from parsed commits: a commit counts when it
 * touches the project's own files, or when it is unscoped and touches files
 * outside any project. The highest bump wins: breaking change, `feat`, `fix`.
 */
export function getBump(commits, ownFiles, nonProjectFiles) {
  let highest = -1;
  for (const { type, scope, isBreaking, affectedFiles } of commits) {
    if (affectedFiles.some((f) => ownFiles.has(f) || (!scope && nonProjectFiles.has(f)))) {
      highest = Math.max(highest, isBreaking ? 2 : type === "feat" ? 1 : type === "fix" ? 0 : -1);
    }
  }
  return BUMPS[highest] ?? null;
}

/**
 * The specifier Nx's conventional commits handling would use for `bump`:
 * a prerelease stays a prerelease, and a preid makes the bump a prerelease.
 */
export function toSpecifier(currentVersion, bump, preid) {
  if (currentVersion.includes("-")) {
    return "prerelease";
  }
  return preid ? `pre${bump}` : bump;
}

/**
 * The latest release tag of a project, resolved by Nx's own lookup with the
 * `releaseTag` options from nx.json, or null if there is none.
 */
export function getLatestTag(projectName, preid, resolveTags) {
  const {
    checkAllBranchesWhen,
    requireSemver = true,
    strictPreid = true,
  } = readNxJson().release?.releaseTag ?? {};
  return getLatestGitTagForPattern("{projectName}@{version}", { projectName }, resolveTags, {
    checkAllBranchesWhen,
    preid,
    requireSemver,
    strictPreid,
  });
}

async function getSpecifiers(projects, preid, firstRelease) {
  const graph = await createProjectGraphAsync({ exitOnError: true });
  const { fileMap } = await createFileMapUsingProjectGraph(graph);
  const nonProjectFiles = new Set(fileMap.nonProjectFiles.map((f) => f.file));
  const repoTags = RepoGitTags.create();

  const specifiers = new Map();
  for (const name of projects) {
    // Sequential on purpose: Nx caches the repository's tags on first use.
    // oxlint-disable-next-line no-await-in-loop
    const latest = await getLatestTag(name, preid, (when) => repoTags.resolveTags(when));
    // Nx's lookup also returns null when git fails, so only a first release may lack a tag.
    if (!latest && !firstRelease) {
      throw new Error(`No release tag found for ${name}. Pass --first-release for a new package.`);
    }
    // Without a tag, Nx falls back to the version on disk and the full history.
    const version =
      latest?.extractedVersion ??
      JSON.parse(readFileSync(join(graph.nodes[name].data.root, "package.json"), "utf-8")).version;
    // oxlint-disable-next-line no-await-in-loop
    const from = latest?.tag ?? (await getFirstGitCommit());
    // oxlint-disable-next-line no-await-in-loop
    const commits = parseCommits(await getGitDiff(from));
    const ownFiles = new Set((fileMap.projectFileMap[name] ?? []).map((f) => f.file));
    const bump = getBump(commits, ownFiles, nonProjectFiles);
    if (bump) {
      specifiers.set(name, toSpecifier(version, bump, preid));
    }
  }
  return specifiers;
}

/**
 * Versions the projects with Nx, committing and tagging the result and
 * creating GitHub releases. `specifier` (an explicit version) applies to all
 * projects; without it, each project gets the bump its commits call for.
 * Returns the projects with a new version.
 */
export async function releaseProjects({ projects, specifier, preid, firstRelease, dryRun }) {
  const specifiers = specifier
    ? new Map(projects.map((p) => [p, specifier]))
    : await getSpecifiers(projects, preid, firstRelease);
  const groups = Map.groupBy(specifiers.keys(), (p) => specifiers.get(p));

  const versionData = {};
  for (const [groupSpecifier, groupProjects] of groups) {
    // Nx versions one group at a time: each run reads and writes the workspace.
    // oxlint-disable-next-line no-await-in-loop
    const { projectsVersionData } = await releaseVersion({
      specifier: groupSpecifier,
      projects: groupProjects,
      preid,
      firstRelease,
      dryRun,
      stageChanges: true,
      gitCommit: false,
      gitTag: false,
    });
    for (const [name, data] of Object.entries(projectsVersionData)) {
      if (data.newVersion !== null || !versionData[name]) {
        versionData[name] = data;
      }
    }
  }

  const released = Object.keys(versionData).filter((name) => versionData[name].newVersion !== null);
  if (released.length === 0) {
    return released;
  }
  // Like `nx release`, render the release notes before committing, so a
  // rendering failure leaves no commit behind. The changelog API can't commit
  // without changelog files, so we commit ourselves and then let it tag, push
  // and create the GitHub releases.
  const changelogOptions = { versionData, projects: [...specifiers.keys()], firstRelease, dryRun };
  await releaseChangelog({
    ...changelogOptions,
    stageChanges: false,
    gitCommit: false,
    gitTag: false,
    gitPush: false,
    createRelease: false,
  });
  await gitCommit({
    messages: ["chore(release): publish"].concat(
      released.map((name) => `- project: ${name} ${versionData[name].newVersion}`),
    ),
    dryRun,
  });
  await releaseChangelog({
    ...changelogOptions,
    stageChanges: false,
    gitCommit: false,
    gitTag: true,
    gitPush: true,
  });
  return released;
}
