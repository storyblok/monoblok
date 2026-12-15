/** Content migration helpers shared by the `migrations` commands and `schema push`. */
import { readdir, rm } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import chalk from "chalk";
import { dirname, join, relative, resolve } from "pathe";
import {
  generateMigrationSource,
  generateSnapshot,
  type MigrationOpSource,
  nextMigrationId,
  type WireComponent,
  type WireFolder,
} from "@storyblok/schema/internal/codegen";
import {
  checkPendingReleases,
  discoverMigrations,
  localJournal,
  MigrationError,
  misnamedMigrationFiles,
} from "@storyblok/schema";
import type { Journal, MigrationFile, MigrationRun, StoryForMigration } from "@storyblok/schema";
import { getMapiClient } from "../../api";
import { getUI } from "../../lib/ui";
import { CommandError, fetchAllPages, toError } from "../../utils";
import { APIError, handleAPIError } from "../../utils/error/api-error";
import { fileExists, importModule, resolvePath, saveToFile } from "../../utils/filesystem";
import { displayPath } from "../schema/utils";
import { fetchStory, updateStory } from "../stories/actions";
import type { Story } from "../stories/constants";
import type { StoryScopeParams } from "../stories/query-params";

/**
 * `js` writes a migration function for `migrations run`, `typed` a `defineMigration` file.
 * @todo(next-major): Remove the `js` format and the options that choose between the two.
 */
export const MIGRATION_FORMATS = ["js", "typed"] as const;
export type MigrationFormat = (typeof MIGRATION_FORMATS)[number];

/** @todo(next-major): Remove with the `js` migration format. */
export function warnJsMigrationsDeprecated(typedOption: string): void {
  getUI().warn(
    `.js migration functions are deprecated and will be removed in the next major version. Pass ${typedOption} to write a typed content migration instead.`,
  );
}

export function migrationsDirectory(path: string | undefined, space: string): string {
  return resolvePath(path, `migrations/${space}`);
}

/**
 * The content migrations in a space's migrations directory. A `.js` file whose
 * name fits the pattern may still be a migration function, told apart by its
 * function default export. A file that fails to load counts as a content
 * migration, so the content migration loader reports the failure.
 */
export async function discoverContentMigrations(directory: string): Promise<MigrationFile[]> {
  const files = await discoverMigrations(directory);
  const isContentMigration = await Promise.all(
    files.map(async ({ file }) => {
      if (!file.endsWith(".js")) return true;
      const module = await importModule(file).catch(() => undefined);
      return typeof module?.default !== "function";
    }),
  );
  return files.filter((_, index) => isContentMigration[index]);
}

export type WriteContentMigrationOptions = {
  path: string | undefined;
  space: string;
  /** Free text the filename slug is derived from. */
  name: string;
  /** The schema entry file, as given on the command line. */
  schemaEntry: string;
  ops: readonly MigrationOpSource[];
  title?: string;
  /**
   * The space's components before the migration and the blocks it reads, for
   * the `.before.ts` snapshot; omit to skip the snapshot.
   */
  before?: {
    components: readonly WireComponent[];
    folders: readonly WireFolder[] | undefined;
    blocks: readonly string[];
  };
};

export type WrittenContentMigration = { migrationPath: string; beforePath?: string };

const TS_TO_JS_EXTENSION: Record<string, string> = {
  ".ts": ".js",
  ".tsx": ".js",
  ".mts": ".mjs",
  ".cts": ".cjs",
};

/**
 * The module specifier a file in `fromDirectory` imports `file` by. TypeScript
 * resolves a `.js` specifier to its `.ts` source under every module resolution
 * mode, including `nodenext`, which rejects one without an extension.
 */
function importSpecifier(fromDirectory: string, file: string): string {
  const specifier = relative(fromDirectory, resolve(file)).replace(
    /\.(?:tsx?|mts|cts)$/,
    (extension) => TS_TO_JS_EXTENSION[extension] ?? extension,
  );
  return specifier.startsWith("../") ? specifier : `./${specifier}`;
}

/**
 * Writes a `defineMigration` file named after its creation time, plus its
 * `.before.ts` snapshot. Refuses to overwrite either file, even the snapshot
 * when `before` is omitted.
 */
export async function writeContentMigration(
  options: WriteContentMigrationOptions,
): Promise<WrittenContentMigration> {
  const directory = migrationsDirectory(options.path, options.space);
  const existing = await discoverMigrations(directory);
  const id = nextMigrationId(
    existing.map((migration) => migration.id),
    options.name,
  );
  const migrationPath = join(directory, `${id}.ts`);
  const beforePath = join(directory, `${id}.before.ts`);

  for (const file of [migrationPath, beforePath]) {
    if (await fileExists(file)) {
      throw new CommandError(
        `${displayPath(file, options.path)} already exists. Move or delete it, then run again.`,
      );
    }
  }

  const source = generateMigrationSource({
    schemaImport: importSpecifier(dirname(migrationPath), options.schemaEntry),
    beforeImport: options.before ? `./${id}.before.js` : undefined,
    title: options.title,
    ops: options.ops,
  });
  if (options.before) {
    await saveToFile(beforePath, generateSnapshot({ ...options.before, migrationId: id }));
  }
  try {
    await saveToFile(migrationPath, source);
  } catch (error) {
    // A snapshot left behind would block a retry within the same second.
    await rm(beforePath, { force: true });
    throw error;
  }

  return options.before ? { migrationPath, beforePath } : { migrationPath };
}

/** Runs are recorded in each space's `rollbacks` directory, beside the legacy rollback files. */
export function contentJournal(path: string | undefined): Journal {
  return localJournal(resolvePath(path, "migrations"));
}

/**
 * Whether a run left stories it matched unmigrated: it was scoped, couldn't
 * read or refused some stories, failed some writes, stopped partway, or was
 * partly rolled back.
 */
export function isPartialRun(run: MigrationRun): boolean {
  return run.partial === true || run.interrupted === true || run.partlyUndoneAt !== undefined;
}

/**
 * The migrations without a run in place that covered every story. The journal
 * records runs on this machine only, so a migration another machine applied is
 * pending here.
 */
export function pendingMigrations(ids: readonly string[], runs: readonly MigrationRun[]): string[] {
  const inPlace = new Set(
    runs.filter((run) => !run.undoneAt && !isPartialRun(run)).map((run) => run.migration),
  );
  return ids.filter((id) => !inPlace.has(id));
}

/** The content migrations of a space without a complete run in place on this machine. */
export async function pendingContentMigrations(
  path: string | undefined,
  space: string,
): Promise<string[]> {
  const [runs, files] = await Promise.all([
    contentJournal(path).list(space),
    discoverContentMigrations(migrationsDirectory(path, space)),
  ]);
  return pendingMigrations(
    files.map((file) => file.id),
    runs,
  );
}

export function toStoryForMigration(story: Story, release?: number): StoryForMigration {
  return {
    id: story.id,
    slug: story.full_slug ?? story.slug ?? String(story.id),
    content: story.content,
    published: story.published,
    unpublished_changes: story.unpublished_changes,
    ...(release === undefined ? {} : { release }),
  };
}

export type NamedRelease = { id: number; name: string };

export function releaseLabel(release: NamedRelease | number): string {
  return typeof release === "number"
    ? `release ${release}`
    : `release "${release.name}" (${release.id})`;
}

/** A story's slug, followed by the release when the version is a release's. */
export function storyVersionLabel(
  story: { slug: string; release?: number },
  releases: readonly NamedRelease[],
): string {
  if (story.release === undefined) return story.slug;
  const release = releases.find(({ id }) => id === story.release);
  return `${story.slug} in ${releaseLabel(release ?? story.release)}`;
}

/**
 * The API saved the draft of a write but refused to publish it, for example
 * because the content breaks the validation of a field the schema requires.
 */
export class DraftNotPublishedError extends Error {}

/** Attempts after the first for a write that got no response, such as a timeout. */
const WRITE_RETRIES = 2;

/** Whether the API answered at all, as opposed to a timeout or a dropped connection. */
function isAnswered(error: unknown): boolean {
  return error instanceof APIError && Boolean(error.response?.status);
}

/** Whether a story holds what a write sent, published too when the write published. */
function holdsWrite(
  story: Story | undefined,
  content: Record<string, unknown>,
  publish: boolean,
): boolean {
  if (!story || !isDeepStrictEqual(story.content, content)) return false;
  return !publish || (story.published === true && !story.unpublished_changes);
}

/**
 * Reads and writes the stories of one command run. A content write without the
 * story's name clears it, so each write carries the name its read returned.
 *
 * A release's version of a story is read and written with the release's id.
 * The API answers a read of a story the release doesn't hold with its main
 * content, and a write to it adds the story to the release, so check
 * {@link releaseHolds} before using what such a read returns.
 */
export function storyAccess(space: string) {
  const names = new Map<number, string>();
  return {
    async read(id: number, release?: number): Promise<Story | undefined> {
      const story = await fetchStory(space, id, { release });
      if (story) names.set(id, story.name);
      return story;
    },
    /**
     * Throws {@link DraftNotPublishedError} when only the publish failed, since
     * the API saves the draft before it validates the publish. A write that
     * gets no response may still have landed, so the story is read back before
     * the write is repeated; writing the same content again is harmless.
     */
    async write(
      id: number,
      content: Record<string, unknown>,
      publish: boolean,
      release?: number,
    ): Promise<void> {
      for (let attempt = 0; ; attempt++) {
        try {
          await updateStory(space, id, {
            story: { content, name: names.get(id) },
            force_update: "1",
            ...(publish ? { publish: 1 } : {}),
            ...(release === undefined ? {} : { release_id: release }),
          });
          return;
        } catch (maybeError) {
          const story = await fetchStory(space, id, { release }).catch(() => undefined);
          if (holdsWrite(story, content, publish)) return;
          const draftSaved = holdsWrite(story, content, false);
          if (isAnswered(maybeError) || attempt >= WRITE_RETRIES) {
            if (publish && draftSaved) {
              throw new DraftNotPublishedError(toError(maybeError).message);
            }
            throw maybeError;
          }
        }
      }
    },
  };
}

export type StoryAccess = ReturnType<typeof storyAccess>;

/** Whether a story read with a release's id holds content in that release. */
export function releaseHolds(story: Story, release: number): boolean {
  return story.release_ids?.includes(release) === true;
}

/** The engine's errors are about the user's migrations or journal, not a CLI failure. */
export function toMigrationCommandError(error: unknown): Error {
  return error instanceof MigrationError ? new CommandError(error.message) : toError(error);
}

export function capitalize(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

async function fetchReleases(space: string) {
  try {
    const { data } = await getMapiClient().releases.list({
      path: { space_id: Number(space) },
      throwOnError: true,
    });
    return data.releases;
  } catch (error) {
    handleAPIError("pull_releases", error);
  }
}

/** The pending releases `--releases` selects: every one, or the ones with these IDs. */
export type ReleaseSelection = "all" | number[];

/**
 * What became of a release since a run: still `pending`, `deployed`, `gone`
 * once deleted, or `unknown` when the lookup failed. The release list names
 * pending releases only, so any other release is looked up on its own.
 */
export type ReleaseState =
  | { state: "pending" | "deployed"; release: NamedRelease }
  | { state: "gone" }
  | { state: "unknown"; error: Error };

export async function fetchReleaseState(
  space: string,
  id: number,
  pending: readonly NamedRelease[],
): Promise<ReleaseState> {
  const known = pending.find((release) => release.id === id);
  if (known) return { state: "pending", release: known };
  const { data, error, response } = await getMapiClient().get<{
    release?: { id: number; name: string; released: boolean };
  }>(`/v1/spaces/${space}/releases/${id}`);
  if (response?.status === 404) return { state: "gone" };
  const release = data?.release;
  if (!release) return { state: "unknown", error: toError(error ?? "The API returned no release") };
  return { state: release.released ? "deployed" : "pending", release };
}

/** The stories in `scope` that hold content in `release`. */
export async function listStoriesInRelease(
  space: string,
  release: number,
  scope: StoryScopeParams = {},
): Promise<{ id: number; slug: string }[]> {
  try {
    const stories = await fetchAllPages(
      (page) =>
        getMapiClient().stories.list({
          path: { space_id: Number(space) },
          query: { ...scope, in_release: release, per_page: 100, page, story_only: true },
          throwOnError: true,
        }),
      (data) => data.stories ?? [],
    );
    return stories.map((story) => ({ id: story.id, slug: story.full_slug ?? story.slug }));
  } catch (error) {
    handleAPIError("pull_stories", error);
  }
}

const RELEASE_ID = /^\d+$/;

/** Parses `--releases`: `all`, or a comma-separated list of release IDs. */
export function parseReleaseSelection(value: string): ReleaseSelection {
  if (value.trim() === "all") return "all";
  const ids = value.split(",").map((id) => id.trim());
  if (!ids.every((id) => RELEASE_ID.test(id))) {
    throw new CommandError(
      `Invalid --releases "${value}". Use "all" or a comma-separated list of release IDs, for example --releases 123,456.`,
    );
  }
  return [...new Set(ids.map(Number))];
}

function selectReleases(
  space: string,
  pending: readonly NamedRelease[],
  selection: ReleaseSelection,
): NamedRelease[] {
  if (selection === "all") return [...pending];
  const unknown = selection.filter((id) => !pending.some((release) => release.id === id));
  if (unknown.length > 0) {
    const list = pending.map((release) => `  - ${release.name} (${release.id})`).join("\n");
    throw new CommandError(
      `${unknown.length === 1 ? `Release ${unknown[0]} isn't` : `Releases ${unknown.join(", ")} aren't`} pending in space ${space}. ${
        pending.length === 0 ? "The space has no pending releases." : `Pending releases:\n${list}`
      }`,
    );
  }
  return pending.filter((release) => selection.includes(release.id));
}

const RELEASE_CONSEQUENCES = {
  run: {
    subject: "This run doesn't change",
    object: "the stories it writes",
    remedy: ({ its, them, selecting }: { its: string; them: string; selecting: boolean }) =>
      selecting ? `add ${them} to --releases` : `pass --releases to migrate ${its} content too`,
  },
  rollback: {
    subject: "This rollback doesn't restore",
    object: "the stories it restores",
    remedy: undefined,
  },
} as const;

export type GuardPendingReleasesOptions = {
  command: keyof typeof RELEASE_CONSEQUENCES;
  allow?: boolean;
  warnOnly?: boolean;
  /** The releases `--releases` selects, which a run migrates and so needs no guard for. */
  select?: ReleaseSelection;
  /** Releases whose content the command handles, such as those a rolled back run migrated. */
  covered?: readonly number[];
};

export type PendingReleasesGuard = {
  /** The pending releases `select` names. */
  selected: NamedRelease[];
  /** Every pending release; absent when they couldn't be checked. */
  pending?: NamedRelease[];
};

/**
 * Refuses, or warns about, pending releases whose content the command leaves
 * as it is, since deploying one later replaces the stories it wrote. Refuses
 * unless `allow` is set; `warnOnly` reports without refusing, for a run that
 * writes nothing. A failed release check is a warning when the command may
 * proceed anyway and selects no release.
 */
export async function guardPendingReleases(
  space: string,
  options: GuardPendingReleasesOptions,
): Promise<PendingReleasesGuard> {
  const { subject, object, remedy } = RELEASE_CONSEQUENCES[options.command];
  const proceedAnyway = options.allow || options.warnOnly;
  let releases: Awaited<ReturnType<typeof fetchReleases>>;
  try {
    releases = await fetchReleases(space);
  } catch (maybeError) {
    // Without the list, no release can be selected.
    if (!proceedAnyway || options.select) {
      throw maybeError;
    }
    getUI().warn(
      `Could not check for pending releases: ${toError(maybeError).message}. Deploying a pending release overwrites ${object}.`,
    );
    return { selected: [] };
  }

  const pendingReleases = releases.filter((release) => !release.released);
  const selected = options.select ? selectReleases(space, pendingReleases, options.select) : [];
  const covered = new Set([...(options.covered ?? []), ...selected.map((release) => release.id)]);
  const check = checkPendingReleases(
    releases.filter((release) => !covered.has(release.id)),
    { allowPendingReleases: proceedAnyway },
  );
  if (options.select && pendingReleases.length === 0) {
    getUI().info(`Space ${space} has no pending releases, so only the main content is migrated.`);
  }
  if (check.pending.length === 0) {
    return { selected, pending: pendingReleases };
  }

  const names = check.pending.map((release) => `  - ${release.name} (${release.id})`).join("\n");
  const one = check.pending.length === 1;
  const releaseContent =
    covered.size > 0
      ? `the content of ${one ? "this release" : "these releases"}`
      : "release content";
  const consequence = `${subject} ${releaseContent}, and deploying ${one ? "the release" : "a release"} overwrites ${object}`;
  const remedyText = remedy?.({
    its: one ? "its" : "their",
    them: one ? "it" : "them",
    selecting: options.select !== undefined,
  });
  if (!check.proceed) {
    const remedies = [
      `Deploy or delete ${one ? "it" : "them"} first`,
      ...(remedyText ? [remedyText] : []),
    ];
    throw new CommandError(
      `Space ${space} has ${plural(check.pending.length, "pending release", "pending releases")}. ${consequence}:\n${names}\n${remedies.join(", ")}, or pass --allow-pending-releases to run anyway.`,
    );
  }
  // A dry run doesn't refuse, so it names the remedy the refusal would give.
  const hint =
    remedyText && options.warnOnly && !options.allow ? `\n${capitalize(remedyText)}.` : "";
  getUI().warn(
    `Space ${space} has ${chalk.bold(plural(check.pending.length, "pending release", "pending releases"))}. ${consequence}:\n${names}${hint}`,
  );
  return { selected, pending: pendingReleases };
}

/**
 * Warns about script files in a migrations directory that no run picks up
 * because of their name. A `.js` file is left out: it runs as a migration
 * function, which reports a misnamed content migration itself.
 */
export async function warnAboutMisnamedMigrations(directory: string): Promise<void> {
  const filenames = await readdir(directory).catch((): string[] => []);
  const misnamed = misnamedMigrationFiles(filenames).filter((file) => !file.endsWith(".js"));
  if (misnamed.length === 0) {
    return;
  }
  const one = misnamed.length === 1;
  getUI().warn(
    `${one ? "This file doesn't" : "These files don't"} run, because ${one ? "its name doesn't" : "their names don't"} match the content migration pattern <number>-<name>.ts, .js, or .mjs: ${misnamed.join(", ")}. <name> holds lowercase letters, digits, and hyphens, for example 0001-rename-card-title.ts.`,
  );
}
