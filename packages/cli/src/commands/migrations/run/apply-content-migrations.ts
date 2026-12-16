import chalk from "chalk";
import { relative } from "pathe";
import { applyMigration, settleRun, storyVersionKey, validateMigration } from "@storyblok/schema";
import type {
  ApplyMigrationOutcome,
  IsTranslatable,
  LandedWrite,
  LoadedMigration,
  MigrationRun,
  PublishMode,
  SchemaLike,
  StoryForMigration,
  ReleaseCoverage,
  StoryInverse,
} from "@storyblok/schema";
import { CommandError, fetchAllPages, isRecord, toError } from "../../../utils";
import { createPipelineBackpressureLock } from "../../../utils/backpressure-lock";
import { APIError, handleAPIError } from "../../../utils/error/api-error";
import { fileExists } from "../../../utils/filesystem";
import { getLogger } from "../../../lib/logger/logger";
import { getUI } from "../../../lib/ui";
import { loadSchemaEntry } from "../../../lib/validation/adapter";
import { loadSchemaModule } from "../../../utils/schema/classify-exports";
import { getMapiClient } from "../../../api";
import { fetchComponents } from "../../components";
import type { Component } from "../../components";
import type { StoryScopeParams } from "../../stories/query-params";
import {
  contentJournal,
  DraftNotPublishedError,
  plural,
  isPartialRun,
  listStoriesInRelease,
  releaseHolds,
  releaseLabel,
  storyAccess,
  storyVersionLabel,
  toStoryForMigration,
} from "../content-migrations";
import type { NamedRelease, StoryAccess } from "../content-migrations";
import { withoutStaleOps } from "./stale-ops";
import type { LiveFields } from "./stale-ops";

const PER_PAGE = 100;
const MIGRATION_EXTENSION = /\.(?:ts|js|mjs)$/;

/**
 * The ids of the stories in `scope` that contain at least one block the
 * migration targets, so the content fetch scales with the blocks it names, not
 * with the space.
 */
async function findCandidateStories(
  space: string,
  targets: readonly string[],
  scope: StoryScopeParams,
): Promise<number[]> {
  const client = getMapiClient();
  const ids = new Set<number>();

  try {
    for (const component of targets) {
      const stories = await fetchAllPages(
        (page) =>
          client.stories.list({
            path: { space_id: Number(space) },
            query: {
              ...scope,
              contain_component: component,
              per_page: PER_PAGE,
              page,
              story_only: true,
            },
            throwOnError: true,
          }),
        (data) => data.stories ?? [],
      );
      for (const story of stories) {
        ids.add(story.id);
      }
    }
  } catch (error) {
    handleAPIError("pull_stories", error);
  }

  return [...ids];
}

/** A story's main version, or the version a pending release holds of it. */
type StoryVersion = { story: number; release?: number };

function containsBlock(value: unknown, blocks: ReadonlySet<string>): boolean {
  if (Array.isArray(value)) return value.some((item) => containsBlock(item, blocks));
  if (!isRecord(value)) return false;
  if (typeof value.component === "string" && blocks.has(value.component)) return true;
  return Object.values(value).some((item) => containsBlock(item, blocks));
}

const BLOCKS_UNAVAILABLE =
  "Could not list the space's blocks, so no migration was applied. Every op of a content migration is checked against them first, so one a later schema push superseded doesn't undo that push. Run the command again.";

/**
 * The space's blocks, which every op of a content migration is checked against
 * before it runs. Fetched before any migration writes, so a failure stops
 * migration functions too.
 */
export async function fetchSpaceBlocks(space: string): Promise<readonly Component[]> {
  try {
    return (await fetchComponents(space)) ?? [];
  } catch (maybeError) {
    const error = toError(maybeError);
    getLogger().error("Failed to list the space's blocks", { space, error });
    if (error instanceof APIError) {
      error.messageStack.push(BLOCKS_UNAVAILABLE);
      throw error;
    }
    throw new Error(`${BLOCKS_UNAVAILABLE} ${error.message}`);
  }
}

function liveFields(components: readonly Component[]): LiveFields {
  return new Map(
    components.map((component) => [
      component.name,
      new Map(Object.entries(component.schema ?? {}).map(([name, field]) => [name, field.type])),
    ]),
  );
}

function storiesAndBlocks(inverse: readonly StoryInverse[]): string {
  const blocks = inverse.reduce((total, entry) => total + entry.patches.length, 0);
  return `${plural(inverse.length, "story", "stories")} (${plural(blocks, "block", "blocks")})`;
}

/** What a run changed: in the main content, then in each release. */
function changeSummary(
  inverse: readonly StoryInverse[],
  releases: readonly NamedRelease[],
): string {
  const main = inverse.filter((entry) => entry.release === undefined);
  const parts = [
    ...(main.length > 0 || inverse.length === 0 ? [storiesAndBlocks(main)] : []),
    ...releases.flatMap((release) => {
      const changed = inverse.filter((entry) => entry.release === release.id);
      return changed.length > 0 ? [`${storiesAndBlocks(changed)} in ${releaseLabel(release)}`] : [];
    }),
  ];
  if (parts.length <= 2) return parts.join(" and ");
  return `${parts.slice(0, -1).join(", ")}, and ${parts[parts.length - 1]}`;
}

/**
 * The stories of one command run, each read at most once and kept up to date
 * with what the run's earlier migrations changed, so a later migration sees an
 * earlier one's output.
 */
function storyCache(space: string, access: StoryAccess, releases: readonly NamedRelease[]) {
  const known = new Map<string, StoryForMigration>();
  /** Story versions an earlier migration changed. */
  const changed = new Set<string>();
  const unreadable = new Set<string>();

  async function readMissing(versions: StoryVersion[]): Promise<number> {
    const lock = createPipelineBackpressureLock();
    let unread = 0;
    await Promise.all(
      versions
        .filter((version) => {
          const key = storyVersionKey(version);
          return !known.has(key) && !unreadable.has(key);
        })
        .map(async (version) => {
          const key = storyVersionKey(version);
          await lock.acquire();
          try {
            const story = await access.read(version.story, version.release);
            const held =
              version.release === undefined || (story && releaseHolds(story, version.release));
            if (story && held) known.set(key, toStoryForMigration(story, version.release));
          } catch (maybeError) {
            unread++;
            unreadable.add(key);
            const error = toError(maybeError);
            const label =
              version.release === undefined
                ? `Story ${version.story}`
                : `Story ${version.story} in ${releaseLabel(releases.find(({ id }) => id === version.release) ?? version.release)}`;
            getUI().warn(`${label} could not be read, so it was not migrated: ${error.message}`);
            getLogger().error("Failed to read story", {
              storyId: version.story,
              release: version.release,
              space,
              error,
            });
          } finally {
            lock.release();
          }
        }),
    );
    return unread;
  }

  return {
    /**
     * The stories one migration runs against: its candidates, and every story
     * an earlier migration changed. The API only matches the content it holds,
     * so in a dry run a block an earlier migration renamed or created is
     * invisible to it, and the engine skips any story the migration leaves
     * unchanged anyway.
     */
    async storiesFor(
      candidates: StoryVersion[],
    ): Promise<{ stories: StoryForMigration[]; unread: number; allRead: boolean }> {
      const unread = await readMissing(candidates);
      const keys = new Set([...candidates.map(storyVersionKey), ...changed]);
      const stories = [...keys].flatMap((key) => known.get(key) ?? []);
      return {
        stories,
        unread,
        allRead: candidates.every((version) => !unreadable.has(storyVersionKey(version))),
      };
    },
    /**
     * The release versions among `versions` that hold one of `blocks`. One that
     * couldn't be read is kept, so the run counts it as unread.
     */
    async holding(
      versions: StoryVersion[],
      blocks: readonly string[],
    ): Promise<{ candidates: StoryVersion[]; unread: number }> {
      const unread = await readMissing(versions);
      const targets = new Set(blocks);
      const candidates = versions.filter((version) => {
        const key = storyVersionKey(version);
        const story = known.get(key);
        return story ? containsBlock(story.content, targets) : unreadable.has(key);
      });
      return { candidates, unread };
    },
    /**
     * What a migration changed. The publish state stays as it was read: the run
     * writes each story once, after its last migration, so every migration
     * decides about publishing from the same state.
     */
    planned(story: StoryForMigration, content: Record<string, unknown>): void {
      const key = storyVersionKey({ story: story.id, release: story.release });
      changed.add(key);
      known.set(key, { ...story, content });
    },
  };
}

/** The one write a story gets, holding what every migration of the run changed. */
type StoryWrite = {
  story: StoryForMigration;
  content: Record<string, unknown>;
  publish: boolean;
  migrations: string[];
};

/**
 * Collects each story's write across migrations: the content the last one left,
 * published when any of them publishes.
 */
function storyWrites() {
  const byStory = new Map<string, StoryWrite>();
  return {
    add(id: string, outcome: ApplyMigrationOutcome): void {
      for (const write of outcome.writes) {
        const key = storyVersionKey({ story: write.story.id, release: write.story.release });
        const known = byStory.get(key);
        byStory.set(key, {
          story: known?.story ?? write.story,
          content: write.content,
          publish: (known?.publish ?? false) || write.publish,
          migrations: [...(known?.migrations ?? []), id],
        });
      }
    },
    all: (): StoryWrite[] => [...byStory.values()],
  };
}

/**
 * The next run's time, later than the previous one's, so run ids, which sort
 * by time, keep the order the migrations ran in.
 */
function nextAppliedAt(previous: Date | undefined): Date {
  const now = new Date();
  return previous && now.getTime() <= previous.getTime() ? new Date(previous.getTime() + 1) : now;
}

type SchemaCheck = {
  entry: LoadedMigration;
  schema: SchemaLike;
  nameOnlyBlocks?: readonly string[];
};

/**
 * Reports every warning, and the errors of every migration in one failure,
 * together with `failures` found before the check, such as unloadable snapshots.
 */
function assertMatchesSchemas(checks: SchemaCheck[], failures: string[] = []): void {
  for (const { entry, schema, nameOnlyBlocks } of checks) {
    const issues = validateMigration(entry.migration, schema, { nameOnlyBlocks });
    for (const issue of issues.filter(({ severity }) => severity === "warning")) {
      getUI().warn(`${entry.id}: op ${issue.op}: ${issue.message}`);
    }
    const errors = issues.filter(({ severity }) => severity === "error");
    if (errors.length > 0) {
      failures.push(
        `${entry.id} does not match the schema:\n${errors
          .map((issue) => `  - op ${issue.op}: ${issue.message}`)
          .join("\n")}`,
      );
    }
  }
  if (failures.length > 0) {
    throw new CommandError(failures.join("\n"));
  }
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/** The newest `snapshotFormat` this CLI reads. */
const SUPPORTED_SNAPSHOT_FORMAT = 1;

/**
 * A schema module that loaded, but isn't a snapshot this CLI reads. The
 * message continues a sentence that starts with the module's path.
 */
class UnreadableSnapshotError extends Error {}

const SNAPSHOT_FORMATS =
  SUPPORTED_SNAPSHOT_FORMAT === 1 ? "1" : `a whole number from 1 to ${SUPPORTED_SNAPSHOT_FORMAT}`;

function assertSnapshotFormat(format: unknown): void {
  if (format === undefined) {
    throw new UnreadableSnapshotError("is invalid: it doesn't export snapshotFormat.");
  }
  if (typeof format !== "number" || !Number.isInteger(format) || format < 1) {
    const printed = typeof format === "number" ? String(format) : JSON.stringify(format);
    throw new UnreadableSnapshotError(
      `is invalid: its snapshotFormat is ${printed}, but must be ${SNAPSHOT_FORMATS}.`,
    );
  }
  if (format > SUPPORTED_SNAPSHOT_FORMAT) {
    throw new UnreadableSnapshotError(
      `has snapshot format ${format}, but this version of the Storyblok CLI reads up to format ${SUPPORTED_SNAPSHOT_FORMAT}. Update the Storyblok CLI.`,
    );
  }
}

/**
 * The `nameOnlyBlocks` of a schema module, refusing a snapshot this CLI cannot
 * read. A schema entry file passed with `--schema` needs no format, but may be
 * a snapshot.
 */
async function loadNameOnlyBlocks(
  file: string,
  { snapshot }: { snapshot: boolean },
): Promise<readonly string[] | undefined> {
  const { nameOnlyBlocks, snapshotFormat } = await loadSchemaModule(file);
  if (snapshot || snapshotFormat !== undefined) {
    assertSnapshotFormat(snapshotFormat);
  }
  if (nameOnlyBlocks !== undefined && !isStringArray(nameOnlyBlocks)) {
    throw new UnreadableSnapshotError(
      "is invalid: its nameOnlyBlocks must be a list of block names.",
    );
  }
  return nameOnlyBlocks;
}

/** The `.before.ts` snapshot of the schema a migration was written against. */
async function findBeforeSnapshot(file: string): Promise<string | undefined> {
  const snapshot = file.replace(MIGRATION_EXTENSION, ".before.ts");
  return (await fileExists(snapshot)) ? snapshot : undefined;
}

/** The check against a snapshot, or why the snapshot could not be loaded. */
async function loadSnapshotCheck(
  entry: LoadedMigration,
  snapshot: string,
): Promise<SchemaCheck | string> {
  try {
    const { schema } = await loadSchemaEntry(snapshot, { requireBlocks: true });
    return {
      entry,
      schema,
      nameOnlyBlocks: await loadNameOnlyBlocks(snapshot, { snapshot: true }),
    };
  } catch (maybeError) {
    const name = `${entry.id}: the schema snapshot ${relative(process.cwd(), snapshot)}`;
    if (maybeError instanceof UnreadableSnapshotError) {
      return `${name} ${maybeError.message}`;
    }
    const [reason] = toError(maybeError).message.split("\n");
    return `${name} could not be loaded: ${reason.trim()}`;
  }
}

/**
 * Checks each migration against its own snapshot, so several migrations can be
 * checked in one run. Returns the ids of the migrations that have none.
 */
async function assertMatchesSnapshots(selected: LoadedMigration[]): Promise<string[]> {
  const unchecked: string[] = [];
  const checks: SchemaCheck[] = [];
  const loadFailures: string[] = [];
  for (const entry of selected) {
    const snapshot = await findBeforeSnapshot(entry.file);
    if (!snapshot) {
      unchecked.push(entry.id);
      continue;
    }
    const check = await loadSnapshotCheck(entry, snapshot);
    if (typeof check === "string") {
      loadFailures.push(check);
    } else {
      checks.push(check);
    }
  }
  if (loadFailures.length > 0) {
    loadFailures.push(
      "Fix the snapshots, check a migration against another schema entry file with --schema, or skip the check with --no-validate.",
    );
  }
  assertMatchesSchemas(checks, loadFailures);
  return unchecked;
}

/** One reason on the same line, several as a list below it. */
function formatReasons(reasons: string[]): string {
  return reasons.length === 1
    ? ` ${reasons[0]}`
    : reasons.map((reason) => `\n  - ${reason}`).join("");
}

function warnPublishedDraftOnly(
  id: string,
  outcome: ApplyMigrationOutcome,
  options: { dryRun: boolean; publish: PublishMode | undefined },
): void {
  const count = outcome.publishedDraftOnly;
  if (count === 0) {
    return;
  }
  const one = count === 1;
  const migrated = options.dryRun
    ? `${plural(count, "published story", "published stories")} would be`
    : plural(count, "published story was", "published stories were");
  const hint = options.publish
    ? `--publish ${options.publish} doesn't select ${one ? "it" : "them"}`
    : "pass --publish to publish with the migration";
  getUI().warn(
    `${id}: ${migrated} migrated as ${one ? "a draft" : "drafts"} only. The published version keeps the old content until someone publishes ${one ? "the story" : "them"}; ${hint}.`,
  );
}

export type ContentMigrationsCheck = {
  migrations: LoadedMigration[];
  /** A schema entry file to check the only migration against, instead of its snapshot. */
  schemaEntry?: string;
  validate: boolean;
};

/**
 * Checks content migrations against the schema each one was written for:
 * `schemaEntry` when given, otherwise the `.before.ts` snapshot beside it.
 */
export async function assertContentMigrationsMatchSchema({
  migrations,
  schemaEntry,
  validate,
}: ContentMigrationsCheck): Promise<void> {
  if (schemaEntry && !validate) {
    throw new CommandError("Pass either --schema or --no-validate, not both.");
  }

  if (schemaEntry) {
    // Each migration expects the schema as it stood before it, so one schema
    // can only describe the first of several.
    if (migrations.length !== 1) {
      throw new CommandError(
        migrations.length === 0
          ? "--schema checks a content migration, but no content migration was selected."
          : `--schema checks one migration against the schema as it stood before that migration. Name the migration to check, for example: storyblok migrations run ${migrations[0].id} --schema ${schemaEntry}`,
      );
    }
    const { schema } = await loadSchemaEntry(schemaEntry, { requireBlocks: true });
    const nameOnlyBlocks = await loadNameOnlyBlocks(schemaEntry, { snapshot: false }).catch(
      (maybeError: unknown) => {
        throw maybeError instanceof UnreadableSnapshotError
          ? new CommandError(`${relative(process.cwd(), schemaEntry)} ${maybeError.message}`)
          : maybeError;
      },
    );
    assertMatchesSchemas([{ entry: migrations[0], schema, nameOnlyBlocks }]);
  } else if (validate) {
    const unchecked = await assertMatchesSnapshots(migrations);
    if (unchecked.length > 0) {
      getUI().warn(
        `Not checked against a schema, because no .before.ts snapshot sits beside ${unchecked.length === 1 ? "it" : "them"}: ${unchecked.join(", ")}. Name a migration and pass --schema to check it against a schema entry file.`,
      );
    }
  }
}

/**
 * Whether each field of the space's blocks is translatable, so a split or merge
 * writes no translation keys to a field whose translations no editor sees.
 */
function translatability(components: readonly Component[]): IsTranslatable {
  const fieldsByBlock = new Map(
    components.map((component) => [component.name, component.schema ?? {}]),
  );
  return (block, field) => {
    const definition: unknown = fieldsByBlock.get(block)?.[field];
    return isRecord(definition) ? definition.translatable === true : undefined;
  };
}

/**
 * Why a run left stories it matched unmigrated, so its migration stays
 * pending: once a later push makes its ops stale, no rerun could migrate them.
 */
function partialReason({
  scoped,
  allRead,
  refusals,
  skippedOps,
}: {
  scoped: boolean;
  allRead: boolean;
  refusals: number;
  skippedOps: number;
}): string | undefined {
  if (scoped) return "it ran only on the stories --starts-with or --query selected";
  if (!allRead) return "some stories it matched couldn't be read";
  if (refusals > 0) return "it refused some stories";
  // A skipped op may wait for the schema push it was written for, which only a later run can apply.
  if (skippedOps > 0) return "it skipped ops the space's blocks don't match";
  return undefined;
}

function withPartial(run: MigrationRun, reason: string | undefined): MigrationRun {
  return reason === undefined ? run : { ...run, partial: true };
}

function stillPending(reason: string | undefined): string {
  return reason === undefined ? "" : ` It stays pending, since ${reason}.`;
}

export type ApplyContentMigrationsOptions = {
  /** The space the migrations write to. */
  space: string;
  path: string | undefined;
  migrations: LoadedMigration[];
  dryRun: boolean;
  publish?: PublishMode;
  scope: StoryScopeParams;
  /** The space's blocks, from {@link fetchSpaceBlocks}. */
  components: readonly Component[];
  /** The pending releases whose version of the stories the run migrates too. */
  releases?: readonly NamedRelease[];
};

/**
 * Applies content migrations in order and records each run so it can be rolled
 * back. Every migration runs in memory first, so a story several of them change
 * is written once. Throws a {@link CommandError} naming every problem once all
 * migrations ran.
 */
export async function applyContentMigrations({
  space,
  path,
  migrations: selected,
  dryRun,
  publish,
  scope,
  components,
  releases = [],
}: ApplyContentMigrationsOptions): Promise<void> {
  const ui = getUI();
  const logger = getLogger();

  const live = liveFields(components);
  const isTranslatable = translatability(components);
  const journal = contentJournal(path);
  const scoped = Object.values(scope).some((value) => value !== undefined);
  const runsInPlace = (await journal.list(space)).filter((run) => !run.undoneAt);
  /** Migrations with a run in place, so a run that changes nothing need not be recorded. */
  const inPlace = new Set(runsInPlace.map((run) => run.migration));
  /** Migrations with a run in place that covered every story they matched. */
  const completeInPlace = new Set(
    runsInPlace.filter((run) => !isPartialRun(run)).map((run) => run.migration),
  );
  const access = storyAccess(space);
  const cache = storyCache(space, access, releases);
  const label = (story: { slug: string; release?: number }) => storyVersionLabel(story, releases);
  /** The stories each release holds, listed once the first migration needs them. */
  let coverage: ReleaseCoverage[] | undefined;
  const writes = storyWrites();
  /** Migrations that changed at least one story, in the order they ran. */
  const applied: {
    id: string;
    outcome: ApplyMigrationOutcome;
    partial: string | undefined;
  }[] = [];
  const refusals: string[] = [];
  let failed = 0;
  let appliedAt: Date | undefined;

  for (const entry of selected) {
    if (entry.migration.ops.length === 0) {
      ui.info(`${entry.id}: has no ops yet, so nothing was applied.`);
      continue;
    }
    const { migration, stale } = withoutStaleOps(entry.migration, live);
    if (migration.ops.length === 0 && completeInPlace.has(entry.id)) {
      ui.info(`${entry.id}: superseded by a later schema change; nothing to do.`);
      continue;
    }
    for (const { reason } of stale) {
      ui.warn(`${entry.id}: ${reason}`);
    }
    if (migration.ops.length === 0) {
      ui.info(
        `${entry.id}: every op was skipped because the space's blocks don't match it, so nothing was applied. If a later schema push changed these fields, the migration is superseded and there's nothing left to do. If the schema change it was written for isn't pushed yet, run "storyblok schema push" first, then run the migration again.`,
      );
      continue;
    }
    const spinner = ui.createSpinner(`${entry.id}: fetching stories...`);
    const mainCandidates = (await findCandidateStories(space, migration.targets, scope)).map(
      (story) => ({ story }),
    );
    coverage ??= await Promise.all(
      releases.map(async (release) => ({
        id: release.id,
        stories: (await listStoriesInRelease(space, release.id, scope)).map(({ id }) => id),
      })),
    );
    const releaseStories = coverage.flatMap(({ id: release, stories: ids }) =>
      ids.map((story) => ({ story, release })),
    );
    const inReleases = await cache.holding(releaseStories, migration.targets);
    const candidates = [...mainCandidates, ...inReleases.candidates];
    const { stories, unread, allRead } = await cache.storiesFor(candidates);
    failed += unread + inReleases.unread;
    const releaseCounts = releases.flatMap((release) => {
      const count = inReleases.candidates.filter(
        (version) => version.release === release.id,
      ).length;
      return count > 0 ? [`, ${count} in ${releaseLabel(release)}`] : [];
    });
    spinner.succeed(
      `${entry.id}: ${plural(mainCandidates.length, "story contains", "stories contain")} ${migration.targets.join(", ")}${releaseCounts.join("")}`,
    );

    appliedAt = nextAppliedAt(appliedAt);
    const outcome = applyMigration({
      migration,
      id: entry.id,
      space,
      stories,
      publish,
      appliedAt,
      isTranslatable,
      ...(coverage.length > 0 ? { releases: coverage } : {}),
    });

    for (const refusal of outcome.refusals) {
      ui.warn(`${chalk.bold(label(refusal))}:${formatReasons(refusal.reason.split("\n"))}`);
    }
    // Stories already migrated by an earlier run neither change nor refuse.
    const refusedEverything =
      outcome.writes.length === 0 && outcome.refusals.length >= candidates.length;
    if (outcome.refusals.length > 0) {
      refusals.push(
        refusedEverything
          ? `${entry.id} refused every story it matched`
          : `${entry.id} refused ${plural(outcome.refusals.length, "story", "stories")}`,
      );
    }

    warnPublishedDraftOnly(entry.id, outcome, { dryRun: Boolean(dryRun), publish });

    for (const write of outcome.writes) {
      cache.planned(write.story, write.content);
    }
    writes.add(entry.id, outcome);

    if (dryRun) {
      ui.info(
        outcome.writes.length === 0
          ? `${entry.id}: would change no stories.`
          : `${entry.id}: would change ${changeSummary(outcome.inverse, releases)}.`,
      );
      ui.list(
        outcome.writes.map(
          (write, index) =>
            `${label(write.story)}: ${plural(outcome.inverse[index].patches.length, "block", "blocks")}`,
        ),
      );
      continue;
    }

    const partial = partialReason({
      scoped,
      allRead,
      refusals: outcome.refusals.length,
      skippedOps: stale.length,
    });
    if (outcome.writes.length === 0) {
      // A run with nothing to change is recorded, so a complete one takes the
      // migration off the pending list; an empty run is never the one rolled
      // back. Only one more complete than the run in place adds anything.
      if (completeInPlace.has(entry.id) || (partial && inPlace.has(entry.id))) {
        ui.info(`${entry.id}: changed no stories, so nothing was recorded.`);
        continue;
      }
      await journal.record(withPartial(outcome.run, partial), []);
      inPlace.add(entry.id);
      if (!partial) completeInPlace.add(entry.id);
      ui.info(
        `${entry.id}: changed no stories, recorded as ${chalk.bold(outcome.run.id)}.${stillPending(partial)}`,
      );
      continue;
    }
    applied.push({ id: entry.id, outcome, partial });
  }

  const notPublished: string[] = [];
  if (!dryRun && applied.length > 0) {
    // Recorded before the first write, so a run that stops partway can still
    // be rolled back. A rollback skips stories whose content never changed.
    for (const { outcome } of applied) {
      await journal.record({ ...outcome.run, interrupted: true }, outcome.inverse);
    }

    /** Whether each story version's write landed published, by {@link storyVersionKey}. */
    const landed = new Map<string, boolean>();
    /** Release versions left out because the release no longer held the story, by {@link storyVersionKey}. */
    const leftRelease = new Set<string>();
    for (const write of writes.all()) {
      const { release } = write.story;
      const key = storyVersionKey({ story: write.story.id, release });
      const context = { storyId: write.story.id, release, migrations: write.migrations, space };
      try {
        // The story may have left the release since it was read, and a write
        // would add it back.
        if (release !== undefined) {
          const current = await access.read(write.story.id, release);
          if (!current || !releaseHolds(current, release)) {
            leftRelease.add(key);
            ui.warn(
              `${chalk.bold(label(write.story))} was left as it is: the release no longer holds it.`,
            );
            continue;
          }
        }
        await access.write(write.story.id, write.content, write.publish, release);
        landed.set(key, write.publish);
        logger.info("Story migrated", context);
      } catch (maybeError) {
        // The draft changed, so the runs record it and a rollback can restore it.
        if (maybeError instanceof DraftNotPublishedError) {
          landed.set(key, false);
          notPublished.push(write.story.slug);
          ui.warn(
            `${chalk.bold(write.story.slug)}: the draft was migrated, but publishing it failed: ${maybeError.message}`,
          );
          logger.error("Failed to publish migrated story", { ...context, error: maybeError });
          continue;
        }
        failed++;
        const error = toError(maybeError);
        ui.warn(`${chalk.bold(label(write.story))} could not be written: ${error.message}`);
        logger.error("Failed to migrate story", { ...context, error });
      }
    }

    for (const { id, outcome, partial } of applied) {
      const landedWrites: LandedWrite[] = outcome.writes.flatMap((write) => {
        const { id: story, release } = write.story;
        const published = landed.get(storyVersionKey({ story, release }));
        return published === undefined ? [] : [{ story, release, published }];
      });
      // An entry for a run that changed nothing would become the most recent
      // run, which `rollback` picks by default, leaving the real work applied.
      if (landedWrites.length === 0) {
        await journal.remove(outcome.run.id);
        ui.info(`${id}: changed no stories, so nothing was recorded.`);
        continue;
      }
      const { run, inverse } = settleRun(outcome, landedWrites);
      const unwritten = outcome.writes.some((write) => {
        const key = storyVersionKey({ story: write.story.id, release: write.story.release });
        return !landed.has(key) && !leftRelease.has(key);
      });
      const reason = partial ?? (unwritten ? "some of its writes failed" : undefined);
      await journal.record(withPartial(run, reason), inverse);
      ui.info(
        `${id}: changed ${changeSummary(inverse, releases)}, recorded as ${chalk.bold(run.id)}.${stillPending(reason)}`,
      );
    }
  }

  const problems = [
    ...refusals,
    ...(notPublished.length > 0
      ? [
          `${plural(notPublished.length, "story was", "stories were")} migrated as ${notPublished.length === 1 ? "a draft" : "drafts"} but could not be published: ${notPublished.join(", ")}`,
        ]
      : []),
    ...(failed > 0
      ? [
          `${plural(failed, "story", "stories")} could not be ${dryRun ? "read" : "read or written"}`,
        ]
      : []),
  ];
  if (problems.length > 0) {
    throw new CommandError(`${problems.join("; ")}. See the warnings above.`);
  }
}
