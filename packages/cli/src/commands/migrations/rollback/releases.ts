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
  /** The covered releases deployed since the run that held `story`, replacing its content. */
  replacing: (story: number) => NamedRelease[];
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
    replacing: (story) =>
      coverage.flatMap(({ id, stories }) => {
        const state = states.get(id);
        return stories.includes(story) && state?.state === "deployed" ? [state.release] : [];
      }),
  };
}

/**
 * Where a rollback restores each recorded story version: a pending release's
 * version to the release, and the main version to the story. Deploying a
 * release replaced the content of the stories it held with its version, so
 * that version is restored to the story instead, and the main version is left
 * as the release deployed it. Versions of releases deleted since the run, or
 * whose state is unknown, are left out.
 */
export function restoreTargets<T>(
  versions: readonly T[],
  versionOf: (version: T) => { story: number; release?: number },
  releases: CoveredReleases,
): { version: T; release?: number }[] {
  const ui = getUI();
  const skipped = new Map<number, number[]>();
  const restoredFromDeployed = new Map<number, NamedRelease>();
  const deployedTwice = new Set<number>();
  const targets = versions.flatMap((version): { version: T; release?: number }[] => {
    const { story, release } = versionOf(version);
    const replacing = releases.replacing(story);
    if (replacing.length > 1) {
      deployedTwice.add(story);
      return [];
    }
    if (release === undefined) {
      return replacing.length === 0 ? [{ version }] : [];
    }
    const state = releases.state(release);
    if (state.state === "pending") return [{ version, release }];
    if (state.state === "deployed") {
      restoredFromDeployed.set(state.release.id, state.release);
      return [{ version }];
    }
    skipped.set(release, [...(skipped.get(release) ?? []), story]);
    return [];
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
  for (const [release, stories] of skipped) {
    const reason =
      releases.state(release).state === "gone"
        ? `Release ${release} no longer exists`
        : `Whether release ${release} is still pending could not be checked`;
    ui.warn(
      `${reason}, so the run's changes to its content were not rolled back. Story ids: ${stories.join(", ")}`,
    );
  }
  return targets;
}
