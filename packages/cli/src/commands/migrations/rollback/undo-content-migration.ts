import { isDeepStrictEqual } from "node:util";
import chalk from "chalk";
import { planUndo, storyVersionKey, undoStories } from "@storyblok/schema";
import type { ConflictingBlock, StoryForMigration, StoryInverse } from "@storyblok/schema";
import { CommandError, isRecord, toError } from "../../../utils";
import { createPipelineBackpressureLock } from "../../../utils/backpressure-lock";
import { APIError } from "../../../utils/error/api-error";
import { getLogger } from "../../../lib/logger/logger";
import { getUI } from "../../../lib/ui";
import {
  contentJournal,
  DraftNotPublishedError,
  capitalize,
  guardPendingReleases,
  plural,
  releaseHolds,
  releaseLabel,
  storyAccess,
  storyVersionLabel,
  toStoryForMigration,
} from "../content-migrations";
import type { PendingRelease } from "../content-migrations";
import type { Story } from "../../stories/constants";
import { listRollbackFiles } from "./actions";
import { warnAboutSchemaGaps } from "./schema-gaps";

const LISTED_ROLLBACK_FILES = 5;

/** Why a rollback without a run id found no run, pointing to the rollback files there are instead. */
async function noRecordedRunMessage(space: string, path: string | undefined): Promise<string> {
  const files = (await listRollbackFiles({ space, path })).reverse();
  if (files.length === 0) {
    return `No content migration runs or rollback files recorded for space ${space}.`;
  }
  const listed = files.slice(0, LISTED_ROLLBACK_FILES).map((file) => file.name);
  const more =
    files.length > listed.length
      ? `, and ${files.length - listed.length} more; list them with "storyblok migrations list --space ${space}"`
      : "";
  return `No content migration runs recorded for space ${space}. To roll back a run of migration functions, pass its rollback file name, for example "storyblok migrations rollback ${listed[0]} --space ${space}". Rollback files, most recent first: ${listed.join(", ")}${more}.`;
}

export type RollbackContentMigrationRunOptions = {
  space: string;
  path: string | undefined;
  /** The recorded run to roll back; defaults to the most recent one not yet rolled back. */
  id?: string;
  force: boolean;
  allowPendingReleases: boolean;
};

/**
 * Rolls back a recorded content migration run block by block. Blocks with
 * fields changed since the run are left as they are unless `force` is set.
 */
export async function rollbackContentMigrationRun({
  space,
  path,
  id: requestedRun,
  force,
  allowPendingReleases,
}: RollbackContentMigrationRunOptions): Promise<void> {
  const ui = getUI();
  const logger = getLogger();

  const journal = contentJournal(path);

  let id = requestedRun;
  if (!id) {
    const runs = await journal.list(space);
    const latest = runs.findLast((run) => !run.undoneAt && run.stories > 0);
    if (!latest) {
      throw new CommandError(
        runs.length === 0
          ? await noRecordedRunMessage(space, path)
          : runs.every((run) => run.undoneAt)
            ? `Every content migration run recorded for space ${space} is already rolled back.`
            : `No content migration run recorded for space ${space} has changes left to roll back. The runs not rolled back changed no stories.`,
      );
    }
    id = latest.id;
    // Named before anything is touched, so a rollback of the wrong run is visible.
    ui.info(
      `Rolling back the most recent run ${chalk.bold(id)} (${latest.title ?? latest.migration}).`,
    );
  }

  if (requestedRun) {
    const run = await journal.read(requestedRun);
    if (!run) {
      throw new CommandError(
        `No recorded run or rollback file "${requestedRun}" for space ${space}. List them with "storyblok migrations list --space ${space}".`,
      );
    }
    if (run.stories === 0) {
      ui.info(
        `Run ${chalk.bold(requestedRun)} changed no stories, so there is nothing to roll back.`,
      );
      return;
    }
  }

  const plan = await planUndo({ journal, space, id });
  if (plan.run.undoneAt) {
    ui.info(`Run ${chalk.bold(id)} was already rolled back at ${plan.run.undoneAt}.`);
  }
  const { pending, deployed } = await guardPendingReleases(space, {
    command: "rollback",
    allow: allowPendingReleases,
    covered: plan.run.releases,
  });
  const releaseStories = restorableReleaseStories(plan.releaseStories, pending, deployed);
  const pendingReleases = pending ?? [];
  /** Release versions are named by their release too, so each version has a slug of its own. */
  const versionOf = (story: Story, release: number | undefined): StoryForMigration => {
    const version = toStoryForMigration(story, release);
    return { ...version, slug: storyVersionLabel(version, pendingReleases) };
  };

  const access = storyAccess(space);
  const stories: StoryForMigration[] = [];
  /** By slug while the story is in the trash, by id once it is gone. */
  const deleted: (string | number)[] = [];
  /** Release versions whose release no longer holds the story, by release. */
  const leftRelease = new Map<number, string[]>();
  /**
   * Story versions that could not be read or written, by {@link storyVersionKey},
   * so a republish they wait for stays pending.
   */
  const unsettled = new Set<string>();
  let failed = 0;
  const lock = createPipelineBackpressureLock();
  const versions: { story: number; release?: number }[] = [
    ...plan.stories.map((story) => ({ story })),
    ...releaseStories,
  ];
  const reads = await Promise.all(
    versions.map(async ({ story: storyId, release }) => {
      await lock.acquire();
      try {
        const story = await access.read(storyId, release);
        const held = release === undefined || (story !== undefined && releaseHolds(story, release));
        return { storyId, release, story, held };
      } catch (error) {
        return { storyId, release, error };
      } finally {
        lock.release();
      }
    }),
  );
  for (const read of reads) {
    if ("error" in read) {
      if (read.error instanceof APIError && read.error.errorId === "not_found") {
        deleted.push(read.storyId);
        continue;
      }
      failed++;
      unsettled.add(storyVersionKey({ story: read.storyId, release: read.release }));
      const error = toError(read.error);
      const story =
        read.release === undefined
          ? `Story ${read.storyId}`
          : `Story ${read.storyId} in ${releaseLabel(findRelease(pendingReleases, read.release))}`;
      ui.warn(`${story} could not be read, so it was not rolled back: ${error.message}`);
      logger.error("Failed to read story", {
        storyId: read.storyId,
        release: read.release,
        run: id,
        space,
        error,
      });
    } else if (read.story?.deleted_at) {
      deleted.push(toStoryForMigration(read.story).slug);
    } else if (read.story && read.held) {
      stories.push(versionOf(read.story, read.release));
    } else if (read.story && read.release !== undefined) {
      const slugs = leftRelease.get(read.release) ?? [];
      slugs.push(toStoryForMigration(read.story).slug);
      leftRelease.set(read.release, slugs);
    }
  }
  for (const [release, slugs] of leftRelease) {
    ui.warn(
      `${capitalize(releaseLabel(findRelease(pendingReleases, release)))} no longer holds ${plural(slugs.length, "story", "stories")} the run changed in it, so there is nothing to roll back there: ${slugs.join(", ")}`,
    );
  }
  if (deleted.length > 0) {
    ui.warn(
      `${plural(deleted.length, "story was", "stories were")} deleted since the run, so there is nothing to roll back there: ${deleted.join(", ")}`,
    );
  }

  const outcome = undoStories({ inverse: plan.inverse, stories, force });

  const unrestorableUids = new Map(
    outcome.unrestorable.map((story) => [story.slug, new Set(story.blocks.map(({ uid }) => uid))]),
  );
  for (const conflict of outcome.conflicts) {
    const unrestorable = unrestorableUids.get(conflict.slug);
    const conflicting = unrestorable
      ? conflict.blocks.filter((block) => !unrestorable.has(block.uid))
      : conflict.blocks;
    const count = conflicting.length;
    if (count === 0) continue;
    const changed = `${chalk.bold(conflict.slug)}: ${plural(count, "block was", "blocks were")} changed since the run`;
    const blocks = describeBlocks(conflicting);
    ui.warn(
      force
        ? `${changed} and will be overwritten: ${blocks}`
        : `${changed} and ${count === 1 ? "is" : "are"} left as ${count === 1 ? "it is" : "they are"}: ${blocks}. Pass --force to overwrite.`,
    );
  }
  for (const unrestorable of outcome.unrestorable) {
    const count = unrestorable.blocks.length;
    ui.warn(
      `${chalk.bold(unrestorable.slug)}: ${plural(count, "block", "blocks")} could not be restored, because ${count === 1 ? "a block it held now sits" : "blocks they held now sit"} elsewhere in the story: ${describeBlocks(unrestorable.blocks)}`,
    );
  }
  for (const gone of outcome.missing) {
    ui.warn(
      `${chalk.bold(gone.slug)}: ${plural(gone.count, "block", "blocks")} the run changed ${gone.count === 1 ? "is" : "are"} no longer in the story; nothing to roll back there.`,
    );
  }

  await warnAboutSchemaGaps(
    space,
    outcome.writes.map((write) => ({
      slug: write.story.slug,
      current: write.story.content,
      restored: write.content,
    })),
  );

  const restored = new Set<string>();
  const republished = new Set<string>();
  /** Restored drafts whose publish failed, so the live version still holds the run's content. */
  const stillLive = new Map<number, { slug: string; draft: unknown }>();
  const failedWrites = new Set<string>();
  const currentInverse = (): StoryInverse[] =>
    plan.inverse.map(({ pendingRepublish, ...entry }): StoryInverse => {
      const live = stillLive.get(entry.story);
      if (live) return { ...entry, pendingRepublish: { draft: live.draft } };
      return pendingRepublish && unsettled.has(storyVersionKey(entry))
        ? { ...entry, pendingRepublish }
        : entry;
    });
  for (const write of outcome.writes) {
    if (!isRecord(write.content)) {
      continue;
    }
    try {
      await access.write(write.story.id, write.content, write.publish, write.story.release);
      (write.publishOnly ? republished : restored).add(write.story.slug);
      logger.info(write.publishOnly ? "Restored draft published" : "Story rolled back", {
        storyId: write.story.id,
        run: id,
        space,
      });
    } catch (maybeError) {
      if (maybeError instanceof DraftNotPublishedError) {
        if (!write.publishOnly) restored.add(write.story.slug);
        stillLive.set(write.story.id, { slug: write.story.slug, draft: write.content });
        // Recorded right away: a rollback that stops before the end would
        // otherwise find the draft restored and never publish it.
        await journal.record(
          { ...plan.run, partlyUndoneAt: new Date().toISOString() },
          currentInverse(),
        );
        ui.warn(
          `${chalk.bold(write.story.slug)}: ${write.publishOnly ? "publishing the restored draft failed" : "the draft was restored, but publishing it failed"}: ${maybeError.message}`,
        );
        logger.error("Failed to publish rolled back story", {
          storyId: write.story.id,
          run: id,
          space,
          error: maybeError,
        });
        continue;
      }
      failed++;
      unsettled.add(storyVersionKey({ story: write.story.id, release: write.story.release }));
      failedWrites.add(write.story.slug);
      const error = toError(maybeError);
      ui.warn(`${chalk.bold(write.story.slug)} could not be written: ${error.message}`);
      logger.error("Failed to roll back story", {
        storyId: write.story.id,
        release: write.story.release,
        run: id,
        space,
        error,
      });
    }
  }

  const notRepublished = outcome.notRepublished.filter((slug) => !failedWrites.has(slug));
  if (notRepublished.length > 0) {
    ui.warn(
      `The run published ${plural(notRepublished.length, "story", "stories")} that ${notRepublished.length === 1 ? "was" : "were"} changed or unpublished since, so only the draft was restored: ${notRepublished.join(", ")}`,
    );
  }
  const firstPublished = outcome.firstPublishedByRun.filter((slug) => restored.has(slug));
  if (firstPublished.length > 0) {
    const one = firstPublished.length === 1;
    ui.warn(
      `The run published ${plural(firstPublished.length, "story", "stories")} for the first time. The draft was restored, but ${one ? "it stays" : "they stay"} published. Unpublish any that shouldn't be live: ${firstPublished.join(", ")}`,
    );
  }

  const kept = force ? outcome.unrestorable : outcome.conflicts;
  const keptChanges = new Set(kept.map((story) => story.slug));
  const written = new Set(outcome.writes.map((write) => write.story.slug));
  const partly = [...restored].filter((slug) => keptChanges.has(slug)).length;
  const leftAsIs = [...keptChanges].filter((slug) => !written.has(slug)).length;
  const stillLiveSlugs = [...stillLive.values()].map(({ slug }) => slug);
  const handled = new Set([...restored, ...republished, ...stillLiveSlugs]);
  const nothingToUndo = versions.length - handled.size - leftAsIs - failed;
  const tally = [
    republished.size > 0 &&
      `published the restored draft of ${plural(republished.size, "story", "stories")}`,
    leftAsIs > 0 &&
      (force
        ? `${plural(leftAsIs, "story", "stories")} not rolled back, because ${leftAsIs === 1 ? "a block now sits elsewhere in it" : "blocks now sit elsewhere in them"}`
        : `${plural(leftAsIs, "story", "stories")} left as changed since the run`),
    nothingToUndo > 0 &&
      `${plural(nothingToUndo, "story", "stories")} had nothing left to roll back`,
    failed > 0 && `${plural(failed, "story", "stories")} failed`,
  ].filter(Boolean);
  ui.info(
    `Rolled back ${plural(restored.size, "story", "stories")}${partly > 0 ? ` (${partly} partly)` : ""} of run ${chalk.bold(id)}${tally.map((part) => `; ${part}`).join("")}.`,
  );

  // Blocks left in place keep the run open, so `rollback --force` without a run
  // still reaches them. So does a failed republish, so a later rollback
  // publishes the restored draft once the space accepts it.
  const inverse = currentInverse();
  const complete = failed === 0 && kept.length === 0 && stillLive.size === 0;
  const now = new Date().toISOString();
  if (complete) {
    await journal.record({ ...plan.run, undoneAt: plan.run.undoneAt ?? now }, inverse);
  } else if (handled.size > 0 || !isDeepStrictEqual(inverse, plan.inverse)) {
    await journal.record({ ...plan.run, partlyUndoneAt: now }, inverse);
  }
  // A run that changed nothing found the stories already migrated, which no
  // longer holds once they are restored, so it no longer takes the migration
  // off the pending list.
  if (complete || handled.size > 0) {
    const emptyRuns = (await journal.list(space)).filter(
      (run) => run.migration === plan.run.migration && run.stories === 0 && !run.undoneAt,
    );
    for (const run of emptyRuns) {
      await journal.record({ ...run, undoneAt: now }, []);
    }
  }
  // The space validates content against its current schema, which may no
  // longer accept the content as it was before the run.
  const keptBlocks = kept.reduce((total, story) => total + story.blocks.length, 0);
  const problems = [
    keptBlocks > 0 &&
      (force
        ? `The run is only partly rolled back: ${plural(keptBlocks, "block", "blocks")} could not be restored, because restoring ${keptBlocks === 1 ? "it" : "them"} would repeat the uid of a block that now sits elsewhere in the story. See the warnings above.`
        : `The run is only partly rolled back: ${plural(keptBlocks, "block was", "blocks were")} changed since the run and left as ${keptBlocks === 1 ? "it is" : "they are"}. Run "storyblok migrations rollback ${id} --force" to overwrite ${keptBlocks === 1 ? "it" : "them"}.`),
    failed > 0 &&
      `${plural(failed, "story", "stories")} could not be rolled back. See the warnings above. If the schema changed since the run, push the schema as it was before the run first, then run "storyblok migrations rollback ${id}" again.`,
    stillLive.size > 0 &&
      `${plural(stillLive.size, "story still publishes", "stories still publish")} the content the run published, because publishing the restored draft failed: ${stillLiveSlugs.join(", ")}. Push the schema as it was before the run, then run "storyblok migrations rollback ${id}" again to publish the restored ${stillLive.size === 1 ? "draft" : "drafts"}.`,
  ].filter(Boolean);
  if (problems.length > 0) {
    throw new CommandError(problems.join("\n"));
  }
}

function findRelease(releases: readonly PendingRelease[], id: number): PendingRelease | number {
  return releases.find((release) => release.id === id) ?? id;
}

/**
 * The release versions of stories a rollback can restore: those of releases
 * still pending. Deploying a release made its content the story's, and a
 * write with the id of a release that isn't pending fails.
 */
function restorableReleaseStories(
  releaseStories: readonly { story: number; release: number }[],
  pending: readonly PendingRelease[] | undefined,
  deployed: readonly PendingRelease[] = [],
): { story: number; release: number }[] {
  const skipped = new Map<number, number[]>();
  const restorable = releaseStories.filter(({ story, release }) => {
    if (pending?.some(({ id }) => id === release)) return true;
    skipped.set(release, [...(skipped.get(release) ?? []), story]);
    return false;
  });
  for (const [id, stories] of skipped) {
    const ids = `Story ids: ${stories.join(", ")}`;
    const release = deployed.find((entry) => entry.id === id);
    if (release) {
      getUI().warn(
        `${capitalize(releaseLabel(release))} was deployed since the run, so its content, with the run's changes, is now the main content of the stories it held. Blocks the run changed there show as changed since the run; --force would replace what the release deployed. ${ids}`,
      );
      continue;
    }
    const reason = pending
      ? `Release ${id} no longer exists`
      : `Whether release ${id} is still pending could not be checked`;
    getUI().warn(`${reason}, so the run's changes to its content were not rolled back. ${ids}`);
  }
  return restorable;
}

function describeBlocks(blocks: ConflictingBlock[]): string {
  return blocks
    .map((block) => `${block.component} ${block.uid} (${block.fields.join(", ")})`)
    .join("; ");
}
