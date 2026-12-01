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
import { CommandError, toError } from "../../utils";
import { APIError, handleAPIError } from "../../utils/error/api-error";
import { fileExists, importModule, resolvePath, saveToFile } from "../../utils/filesystem";
import { displayPath } from "../schema/utils";
import { fetchStory, updateStory } from "../stories/actions";
import type { Story } from "../stories/constants";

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

export function toStoryForMigration(story: Story): StoryForMigration {
  return {
    id: story.id,
    slug: story.full_slug ?? story.slug ?? String(story.id),
    content: story.content,
    published: story.published,
    unpublished_changes: story.unpublished_changes,
  };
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
 */
export function storyAccess(space: string) {
  const names = new Map<number, string>();
  return {
    async read(id: number): Promise<Story | undefined> {
      const story = await fetchStory(space, id);
      if (story) names.set(id, story.name);
      return story;
    },
    /**
     * Throws {@link DraftNotPublishedError} when only the publish failed, since
     * the API saves the draft before it validates the publish. A write that
     * gets no response may still have landed, so the story is read back before
     * the write is repeated; writing the same content again is harmless.
     */
    async write(id: number, content: Record<string, unknown>, publish: boolean): Promise<void> {
      for (let attempt = 0; ; attempt++) {
        try {
          await updateStory(space, id, {
            story: { content, name: names.get(id) },
            force_update: "1",
            ...(publish ? { publish: 1 } : {}),
          });
          return;
        } catch (maybeError) {
          const story = await fetchStory(space, id).catch(() => undefined);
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

/** The engine's errors are about the user's migrations or journal, not a CLI failure. */
export function toMigrationCommandError(error: unknown): Error {
  return error instanceof MigrationError ? new CommandError(error.message) : toError(error);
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

/**
 * Content in a release is stored apart from the story, so a run cannot change
 * it, and deploying the release later replaces the story the run wrote.
 * Refuses unless `allow` is set; `warnOnly` reports without refusing, for a run
 * that writes nothing. When the run may proceed anyway, a failed release check
 * is a warning rather than a reason to stop.
 */
const RELEASE_CONSEQUENCES = {
  run: { subject: "This run doesn't change", object: "the stories it writes" },
  rollback: { subject: "This rollback doesn't restore", object: "the stories it restores" },
} as const;

export async function guardPendingReleases(
  space: string,
  options: { command: keyof typeof RELEASE_CONSEQUENCES; allow?: boolean; warnOnly?: boolean },
): Promise<void> {
  const { subject, object } = RELEASE_CONSEQUENCES[options.command];
  const proceedAnyway = options.allow || options.warnOnly;
  let releases: Awaited<ReturnType<typeof fetchReleases>>;
  try {
    releases = await fetchReleases(space);
  } catch (maybeError) {
    if (!proceedAnyway) {
      throw maybeError;
    }
    getUI().warn(
      `Could not check for pending releases: ${toError(maybeError).message}. Deploying a pending release overwrites ${object}.`,
    );
    return;
  }

  const check = checkPendingReleases(releases, { allowPendingReleases: proceedAnyway });
  if (check.pending.length === 0) {
    return;
  }

  const names = check.pending.map((release) => `  - ${release.name} (${release.id})`).join("\n");
  const one = check.pending.length === 1;
  const consequence = `${subject} release content, and deploying ${one ? "the release" : "a release"} overwrites ${object}`;
  if (!check.proceed) {
    throw new CommandError(
      `Space ${space} has ${plural(check.pending.length, "pending release", "pending releases")}. ${consequence}:\n${names}\nDeploy or delete ${one ? "it" : "them"} first, or pass --allow-pending-releases to run anyway.`,
    );
  }
  getUI().warn(
    `Space ${space} has ${chalk.bold(plural(check.pending.length, "pending release", "pending releases"))}. ${consequence}:\n${names}`,
  );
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
