/**
 * Applies one content migration across a set of stories and reports what should
 * be written.
 */
import type { CompiledMigration } from "./define-migration";
import {
  type MigrationRun,
  type PublishState,
  type ReleaseCoverage,
  runId,
  type StoryInverse,
  storyVersionKey,
} from "./journal";
import { type IsTranslatable, runMigrationOnStory } from "./runner";
import { isRecord } from "../utils/is-record";

export type StoryForMigration = {
  id: number;
  slug: string;
  content: unknown;
  published?: boolean | null;
  unpublished_changes?: boolean | null;
  /**
   * The pending release this version of the story belongs to; absent for the
   * main version. A release version is never published: deploying the release
   * publishes it.
   */
  release?: number;
};

/**
 * Which written stories are also published:
 * - `all`: every one, including stories that were never published.
 * - `published`: only published stories whose live version matched the draft,
 *   so publishing ships only the migration.
 * - `published-with-changes`: only published stories whose draft was already
 *   ahead of the live version, so publishing also ships an editor's pending
 *   changes.
 */
export type PublishMode = "all" | "published" | "published-with-changes";

export type ApplyMigrationInput = {
  migration: CompiledMigration;
  /** Filename-derived migration id, so a repeat run against a space is visible. */
  id: string;
  space: string;
  stories: StoryForMigration[];
  /** Omitted: write drafts only. */
  publish?: PublishMode;
  /**
   * Whether a field is translatable in the space, so `splitField` and
   * `mergeFields` write no translation keys to a field that is not. Omitted:
   * they write translation keys to every target.
   */
  isTranslatable?: IsTranslatable;
  appliedAt?: Date;
  /** The pending releases the run covers, recorded as {@link MigrationRun.releases}. */
  releases?: ReleaseCoverage[];
};

export type MigrationWrite = {
  story: StoryForMigration;
  content: Record<string, unknown>;
  publish: boolean;
};

export type ApplyMigrationOutcome = {
  /**
   * The journal entry for every write. Once the writes are done, record what
   * {@link settleRun} returns instead.
   */
  run: MigrationRun;
  inverse: StoryInverse[];
  writes: MigrationWrite[];
  /** A story refused for several ops has one line per op in its reason. */
  refusals: { slug: string; release?: number; reason: string }[];
  /**
   * Written stories that are published but whose write is not. Their live
   * version keeps the old shape until anyone publishes them, at which point the
   * migration goes live with no further action.
   */
  publishedDraftOnly: number;
};

function publishStateOf(story: StoryForMigration): PublishState {
  return {
    published: story.published === true,
    unpublishedChanges: story.unpublished_changes === true,
  };
}

function shouldPublish(state: PublishState, mode: PublishMode | undefined): boolean {
  switch (mode) {
    case "all":
      return true;
    case "published":
      return state.published && !state.unpublishedChanges;
    case "published-with-changes":
      return state.published && state.unpublishedChanges;
    default:
      return false;
  }
}

function refusalReason(
  migration: CompiledMigration,
  result: ReturnType<typeof runMigrationOnStory>,
): string | undefined {
  const opLabel = (entry: { uid: string; op: number }) =>
    `op ${entry.op} (${migration.ops[entry.op]?.kind}) on block ${entry.uid}`;

  // Both instabilities are refused, but they have different culprits: content
  // that arrived with repeated ids sends the author to the story, not to the
  // migration. Only a story the migration reaches is refused for them; one it
  // does not touch is not its concern.
  if (result.matched > 0 && result.unstableUids.preExisting.length > 0) {
    return `This story already contains repeated block ids (${result.unstableUids.preExisting.join(", ")}); they would be renumbered on write, stranding the record needed to roll back the run.`;
  }
  if (result.unstableUids.duplicate.length > 0 || result.unstableUids.missing > 0) {
    const detail =
      result.unstableUids.duplicate.length > 0
        ? `repeated ids ${result.unstableUids.duplicate.join(", ")}`
        : `${result.unstableUids.missing} block(s) without an id`;
    return `The migration left this story with ${detail}; they would be renumbered on write, stranding the record needed to roll back the run.`;
  }
  if (result.refusedOps.length > 0) {
    return result.refusedOps
      .map((entry) => `${opLabel(entry)} was refused: ${entry.reason}`)
      .join("\n");
  }
  if (result.nonIdempotent.length > 0) {
    return `Running the migration again would keep changing this story: ${result.nonIdempotent.map(opLabel).join(", ")} changed it again on a second pass.`;
  }
  return undefined;
}

export function applyMigration(input: ApplyMigrationInput): ApplyMigrationOutcome {
  const appliedAt = input.appliedAt ?? new Date();
  const writes: MigrationWrite[] = [];
  const refusals: ApplyMigrationOutcome["refusals"] = [];
  const inverse: StoryInverse[] = [];

  for (const story of input.stories) {
    const result = runMigrationOnStory(input.migration, story.content, {
      isTranslatable: input.isTranslatable,
    });
    const reason = refusalReason(input.migration, result);
    if (reason) {
      refusals.push({
        slug: story.slug,
        ...(story.release === undefined ? {} : { release: story.release }),
        reason,
      });
      continue;
    }
    if (!result.changed) {
      continue;
    }

    // The runner returns a clone of the content it was given, so a story whose
    // content is not a block has nothing writable to offer.
    if (!isRecord(result.content)) {
      continue;
    }

    const before = publishStateOf(story);
    const publish = story.release === undefined && shouldPublish(before, input.publish);
    inverse.push({
      story: story.id,
      ...(story.release === undefined ? {} : { release: story.release }),
      patches: result.inverse,
      before,
      publishedByRun: publish,
    });
    writes.push({ story, content: result.content, publish });
  }

  return {
    run: {
      id: runId(input.id, appliedAt),
      space: input.space,
      migration: input.id,
      title: input.migration.title,
      appliedAt: appliedAt.toISOString(),
      stories: inverse.length,
      blocks: inverse.reduce((total, entry) => total + entry.patches.length, 0),
      ...(input.releases === undefined ? {} : { releases: input.releases }),
    },
    inverse,
    writes,
    refusals,
    publishedDraftOnly: writes.filter(
      (write) =>
        write.story.release === undefined && write.story.published === true && !write.publish,
    ).length,
  };
}

/** A write that saved the story's draft, and whether its publish succeeded too. */
export type LandedWrite = { story: number; release?: number; published: boolean };

/**
 * The journal entry and inverse for the writes that landed. A write whose
 * draft was saved but whose publish failed is recorded as a draft-only write,
 * so an undo neither republishes it nor reports it as published by the run.
 */
export function settleRun(
  outcome: ApplyMigrationOutcome,
  landed: readonly LandedWrite[],
): { run: MigrationRun; inverse: StoryInverse[] } {
  const published = new Map(landed.map((write) => [storyVersionKey(write), write.published]));
  const inverse = outcome.inverse
    .filter((entry) => published.has(storyVersionKey(entry)))
    .map((entry) => ({
      ...entry,
      publishedByRun: entry.publishedByRun && published.get(storyVersionKey(entry)) === true,
    }));
  return {
    run: {
      ...outcome.run,
      stories: inverse.length,
      blocks: inverse.reduce((total, entry) => total + entry.patches.length, 0),
    },
    inverse,
  };
}
