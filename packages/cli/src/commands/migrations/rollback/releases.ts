import type { ReleaseCoverage } from "@storyblok/schema";
import { getUI } from "../../../lib/ui";
import { CommandError } from "../../../utils";
import {
  capitalize,
  fetchReleaseState,
  listStoriesInRelease,
  type NamedRelease,
  plural,
  releaseLabel,
  type ReleaseState,
} from "../content-migrations";

export type CoveredReleases = {
  state: (release: number) => ReleaseState;
  /**
   * The covered releases that held `story`: those deployed since the run,
   * which replaced its content, and those whose state is unknown or that were
   * deleted since, which may have.
   */
  replacing: (story: number) => { deployed: NamedRelease[]; unknown: number[]; gone: number[] };
};

/**
 * What became of the releases a run covered since it ran. Refuses, unless
 * `allow` is set, when a pending one now holds a story whose main content the
 * run changed but that it didn't hold at the run: an editor may have added the
 * story with the run's changes, which deploying the release brings back.
 */
export async function resolveCoveredReleases(
  space: string,
  options: {
    coverage: readonly ReleaseCoverage[];
    /** Absent when the pending releases couldn't be checked. */
    pending: readonly NamedRelease[] | undefined;
    /** The stories whose main content the run changed, by id. */
    changed: ReadonlySet<number>;
    /** Whether `coverage` names every story each release held, rather than only those the run changed. */
    knowsHeldStories: boolean;
    allow: boolean;
  },
): Promise<CoveredReleases> {
  const { coverage, pending, changed, knowsHeldStories, allow } = options;
  const states = new Map<number, ReleaseState>();
  for (const { id } of coverage) {
    states.set(
      id,
      pending
        ? await fetchReleaseState(space, id, pending)
        : { state: "unknown", error: new Error("the pending releases could not be checked") },
    );
  }

  if (knowsHeldStories) {
    const gained: string[] = [];
    for (const { id, stories } of coverage) {
      const state = states.get(id);
      if (state?.state !== "pending") continue;
      const held = new Set(stories);
      const added = (await listStoriesInRelease(space, id)).filter(
        (story) => !held.has(story.id) && changed.has(story.id),
      );
      if (added.length > 0) {
        gained.push(
          `${capitalize(releaseLabel(state.release))} now holds stories the run changed that it didn't hold at the run: ${added.map(({ slug }) => slug).join(", ")}.`,
        );
      }
    }
    if (gained.length > 0) {
      const consequence =
        "Their release version may hold the run's changes, which deploying the release brings back.";
      if (!allow) {
        throw new CommandError(
          `${gained.join("\n")}\n${consequence} Deploy or delete the release first, or pass --allow-pending-releases to roll back anyway.`,
        );
      }
      getUI().warn(`${gained.join("\n")}\n${consequence}`);
    }
  }

  const unknownState = (): ReleaseState => ({
    state: "unknown",
    error: new Error("the release wasn't checked"),
  });
  return {
    state: (release) => states.get(release) ?? unknownState(),
    replacing: (story) => {
      const deployed: NamedRelease[] = [];
      const unknown: number[] = [];
      const gone: number[] = [];
      for (const { id, stories } of coverage) {
        if (!stories.includes(story)) continue;
        const state = states.get(id);
        if (state?.state === "deployed") deployed.push(state.release);
        if (state?.state === "unknown") unknown.push(id);
        if (state?.state === "gone") gone.push(id);
      }
      return { deployed, unknown, gone };
    },
  };
}

/**
 * Where a rollback restores each recorded story version: a pending release's
 * version to the release, and the main version to the story. Deploying a
 * release replaced the content of the stories it held with its version, so
 * that version is restored to the story instead, and the main version is left
 * as the release deployed it. Versions of releases deleted since the run are
 * left out. So are the versions of stories a release whose state is unknown
 * held, counted as `unchecked`, since a later rollback can still restore them.
 */
export function restoreTargets<T>(
  versions: readonly T[],
  versionOf: (version: T) => { story: number; release?: number },
  releases: CoveredReleases,
): { targets: { version: T; release?: number }[]; unchecked: number } {
  const ui = getUI();
  const gone = new Map<number, number[]>();
  const unchecked = new Map<number, Set<number>>();
  const restoredFromDeployed = new Map<number, NamedRelease>();
  const deployedTwice = new Set<number>();
  let uncheckedVersions = 0;
  const targets = versions.flatMap((version): { version: T; release?: number }[] => {
    const { story, release } = versionOf(version);
    const state = release === undefined ? undefined : releases.state(release);
    if (state?.state === "pending") return [{ version, release }];
    if (release !== undefined && state?.state === "gone") {
      gone.set(release, [...(gone.get(release) ?? []), story]);
      return [];
    }
    // The main version, or the version of a deployed release or one whose
    // state is unknown: each depends on which release replaced the story's content.
    const replacing = releases.replacing(story);
    const unknown = [
      ...(release !== undefined && state?.state === "unknown" ? [release] : []),
      ...replacing.unknown,
    ];
    if (unknown.length > 0) {
      for (const id of unknown) unchecked.set(id, (unchecked.get(id) ?? new Set()).add(story));
      uncheckedVersions++;
      return [];
    }
    if (replacing.deployed.length > 1) {
      deployedTwice.add(story);
      return [];
    }
    if (state?.state === "deployed") {
      restoredFromDeployed.set(state.release.id, state.release);
      return [{ version }];
    }
    return replacing.deployed.length === 0 ? [{ version }] : [];
  });

  for (const release of restoredFromDeployed.values()) {
    ui.warn(
      `${capitalize(releaseLabel(release))} was deployed since the run and replaced the content of the stories it held, so their content is rolled back to what the release held before the run. Their published version keeps the deployed content until they are published.`,
    );
  }
  if (deployedTwice.size > 0) {
    ui.warn(
      `More than one release the run migrated held ${plural(deployedTwice.size, "story", "stories")} and was deployed since the run, so which content to restore is unclear and ${deployedTwice.size === 1 ? "it was" : "they were"} not rolled back. Story ids: ${[...deployedTwice].join(", ")}`,
    );
  }
  for (const [release, stories] of gone) {
    ui.warn(
      `Release ${release} no longer exists, so the run's changes to its content were not rolled back. Story ids: ${stories.join(", ")}`,
    );
  }
  for (const [release, stories] of unchecked) {
    ui.warn(
      `Whether release ${release} is still pending could not be checked, so the stories it held were not rolled back. Story ids: ${[...stories].join(", ")}`,
    );
  }
  return { targets, unchecked: uncheckedVersions };
}
