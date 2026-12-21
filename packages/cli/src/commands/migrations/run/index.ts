import type { Command } from "commander";
import chalk from "chalk";
import { basename } from "pathe";
import { loadMigrations } from "@storyblok/schema";
import type { LoadedMigration, PublishMode, ReleaseCoverage } from "@storyblok/schema";
import { getUI } from "../../../lib/ui";
import { getLogger } from "../../../lib/logger/logger";
import { FileTransport } from "../../../lib/logger/logger-transport-file";
import { getReporter } from "../../../lib/reporter/reporter";
import { colorPalette, commands } from "../../../constants";
import {
  CommandError,
  EXIT_CODE_RUNTIME_ERROR,
  handleError,
  requireAuthentication,
} from "../../../utils";
import { createRegexFromGlob } from "../../../utils/format";
import { importUserModuleDefault } from "../../../utils/user-module";
import { session } from "../../../session";
import type { MigrationFile, MigrationsRunOptions } from "./constants";
import { migrationsCommand } from "../command";
import { buildStoryScopeParams } from "../../stories/query-params";
import type { StoryScopeParams } from "../../stories/query-params";
import { createStoriesStream } from "./streams/stories-stream";
import { readMigrationFiles } from "./actions";
import { removeRollbackFileWithoutStories, saveRollbackReleases } from "../rollback/actions";
import { MigrationStream } from "./streams/migrations-transform";
import { isLegacyMigrationFilename, migrationTargetsComponent } from "../migration-filename";
import { UpdateStream } from "./streams/update-stream";
import { pipeline } from "node:stream";
import { type FailedStoryReport, listFailedStories } from "./failed-stories";
import {
  discoverContentMigrations,
  capitalize,
  guardPendingReleases,
  migrationsDirectory,
  parseReleaseSelection,
  plural,
  releaseLabel,
  type NamedRelease,
  type ReleaseSelection,
  toMigrationCommandError,
  warnAboutMisnamedMigrations,
} from "../content-migrations";
import {
  applyContentMigrations,
  assertContentMigrationsMatchSchema,
  fetchSpaceBlocks,
} from "./apply-content-migrations";

const PUBLISH_MODES: readonly PublishMode[] = ["all", "published", "published-with-changes"];
/** Lets a content migration be named by its filename, as shell completion produces it. */
const MIGRATION_EXTENSION = /\.(?:ts|js|mjs)$/;

function isPublishMode(value: unknown): value is PublishMode {
  return PUBLISH_MODES.some((mode) => mode === value);
}

type SelectedMigrations = {
  functions: MigrationFile[];
  content: LoadedMigration[];
};

/**
 * The migrations a run applies. Every `.js` file is a migration function, and
 * every file the engine discovers is a content migration; a `.js` file that is
 * both is told apart by its default export. `name` selects the migration
 * functions of a component and the content migration with that id.
 */
async function selectMigrations(options: {
  space: string;
  path: string;
  name: string | undefined;
  filter: string | undefined;
}): Promise<SelectedMigrations> {
  const { space, path, name, filter } = options;
  const directory = migrationsDirectory(path, space);
  const jsFiles = await readMigrationFiles({ space, path, filter });

  const contentFiles = new Set(
    (await discoverContentMigrations(directory)).map(({ file }) => basename(file)),
  );

  const functions = jsFiles.filter(
    (file) => !contentFiles.has(file.name) && (!name || migrationTargetsComponent(file.name, name)),
  );

  const id = name?.replace(MIGRATION_EXTENSION, "");
  const filterPattern = filter ? createRegexFromGlob(filter) : undefined;
  const content = await loadMigrations(
    directory,
    (file) => importUserModuleDefault(file, "migration file"),
    {
      filter: (migration) =>
        contentFiles.has(basename(migration.file)) &&
        (!id || migration.id === id) &&
        (!filterPattern || filterPattern.test(migration.id)),
    },
  );

  return { functions, content };
}

type MigrationFunctionsOptions = {
  migrationFiles: MigrationFile[];
  space: string;
  fromSpace: string;
  path: string;
  componentName: string | undefined;
  scope: StoryScopeParams;
  publish: PublishMode | undefined;
  dryRun: boolean;
  verbose: boolean;
};

type StageCounts = { total: number; succeeded: number; failed: number };

type VersionResults = {
  /** The stories the listed version belongs to. */
  listed: number[];
  fetchResults: StageCounts;
  migrationResults: StageCounts & { skipped: number };
  updateResults: StageCounts;
  fatalError: Error | null;
};

/**
 * Runs the migration functions on one version of the stories: the main one, or
 * the one `release` holds. Failed stories are added to `failedStories`.
 */
async function runMigrationFunctionsOnVersion(
  options: MigrationFunctionsOptions & {
    release: NamedRelease | undefined;
    timestamp: number;
    failedStories: FailedStoryReport[];
  },
): Promise<VersionResults> {
  const {
    migrationFiles,
    space,
    fromSpace,
    path,
    componentName,
    scope,
    publish,
    dryRun,
    release,
    timestamp,
    failedStories,
  } = options;
  const ui = getUI();
  const storiesProgress = ui.createProgressBar({ title: "Fetching Stories...".padEnd(19) });
  const migrationsProgress = ui.createProgressBar({ title: "Applying Migrations".padEnd(19) });
  const updateProgress = ui.createProgressBar({ title: "Updating Stories...".padEnd(19) });

  const failedBefore = failedStories.length;
  let listedStories = 0;
  let fetchedStories = 0;
  let fetchFailedStories = 0;
  let notInRelease = 0;
  const listed: number[] = [];

  const storiesStream = await createStoriesStream({
    spaceId: space,
    params: {
      componentName,
      ...scope,
    },
    release: release?.id,
    onListed: (storyId) => listed.push(storyId),
    onTotal: (total) => {
      listedStories = total;
      storiesProgress.setTotal(total);
      migrationsProgress.setTotal(total);
    },
    onProgress: () => {
      fetchedStories++;
      storiesProgress.increment();
    },
    onNotInRelease: () => {
      notInRelease++;
      migrationsProgress.increment();
    },
    onError: ({ storyId, name, full_slug, error }) => {
      fetchFailedStories++;
      storiesProgress.increment();
      // The story never reaches the migration stage, which would count it.
      migrationsProgress.increment();
      failedStories.push({
        id: storyId,
        name,
        full_slug,
        release,
        step: "fetch",
        error: error.message,
      });
    },
  });

  const migrationStream = new MigrationStream({
    migrationFiles,
    space,
    sourceSpace: fromSpace,
    path,
    componentName,
    dryRun,
    timestamp,
    onTotal: (total) => {
      updateProgress.setTotal(total);
    },
    onProgress: () => {
      migrationsProgress.increment();
    },
    onError: ({ storyId, name, full_slug, error, migrationName }) => {
      failedStories.push({
        id: storyId,
        name,
        full_slug,
        release,
        step: "migrate",
        migration: migrationName,
        error: error.message,
      });
    },
  });

  const updateStream = new UpdateStream({
    space,
    publish,
    dryRun,
    onProgress: () => {
      updateProgress.increment();
    },
    onError: ({ storyId, name, full_slug, error }) => {
      failedStories.push({
        id: storyId,
        name,
        full_slug,
        release,
        step: "update",
        error: error.message,
      });
    },
  });

  // An error that stops the run (e.g. revoked credentials) is reported
  // after the summary of what happened until then.
  const fatalError = await new Promise<Error | null>((resolve) => {
    pipeline(storiesStream, migrationStream, updateStream, (err) => {
      resolve(err ?? null);
    });
  });

  ui.stopAllProgressBars();

  const migrationStreamResults = migrationStream.getResults();
  const migrationResults = {
    total: migrationStreamResults.totalProcessed,
    succeeded: migrationStreamResults.successful.length,
    skipped: migrationStreamResults.skipped.length,
    failed: migrationStreamResults.failed.length,
  };
  const updateStreamResults = updateStream.getResults();
  const updateResults = {
    total: updateStreamResults.totalProcessed,
    succeeded: updateStreamResults.successful.length,
    failed: updateStreamResults.failed.length,
  };

  const fetchResults = {
    total: fetchedStories + fetchFailedStories,
    succeeded: fetchedStories,
    failed: fetchFailedStories,
  };

  const prefix = release ? `${capitalize(releaseLabel(release))}: ` : "";
  // When the story list itself failed, there is nothing to summarize.
  if (fatalError && listedStories > 0) {
    // Stories still on their way between stages when the run stopped
    // were neither saved nor failed, so the counts below miss them.
    const finishedStories =
      fetchResults.failed +
      notInRelease +
      migrationResults.failed +
      migrationResults.skipped +
      updateResults.total;
    ui.warn(`${prefix}Run stopped after ${finishedStories} of ${listedStories} stories.`);
  }
  if (!fatalError || listedStories > 0) {
    ui.info(`${prefix}${migrationStream.getSummary()}`);
  }
  // "No stories required updates." would contradict the failures listed later.
  const failedHere = failedStories.length - failedBefore;
  if (updateResults.total > 0 || (!fatalError && failedHere === 0)) {
    ui.info(`${prefix}${updateStream.getSummary()}`);
  }

  return { listed, fetchResults, migrationResults, updateResults, fatalError };
}

function addCounts<T extends Record<string, number>>(into: T, counts: T): void {
  for (const key of Object.keys(counts) as (keyof T)[]) {
    into[key] = (into[key] + counts[key]) as T[keyof T];
  }
}

async function runMigrationFunctions(
  options: MigrationFunctionsOptions & { releases: readonly NamedRelease[] },
): Promise<{ stopped: boolean }> {
  const { migrationFiles, releases, verbose } = options;
  const ui = getUI();
  const logger = getLogger();
  const reporter = getReporter();

  const legacyMigrations = migrationFiles.filter((file) => isLegacyMigrationFilename(file.name));
  if (legacyMigrations.length > 0) {
    const names = legacyMigrations.map((file) => file.name).join(", ");
    ui.warn(
      `These migration files were generated by an older version and are still applied by their file name: ${names}. Regenerate them with "storyblok migrations generate <component-name>" so they keep working.`,
    );
    logger.warn("Applying migration files generated under legacy names", {
      migrationNames: legacyMigrations.map((file) => file.name),
    });
  }

  // Every stage reports its failed stories here, so the summary lists them
  // once, grouped by reason, whichever stage and version they failed in.
  const failedStories: FailedStoryReport[] = [];
  // One rollback file holds every version the run changed.
  const timestamp = Date.now();
  const fetchResults = { total: 0, succeeded: 0, failed: 0 };
  const migrationResults = { total: 0, succeeded: 0, skipped: 0, failed: 0 };
  const updateResults = { total: 0, succeeded: 0, failed: 0 };
  let fatalError: Error | null = null;
  const coverage: ReleaseCoverage[] = [];
  // Release versions go first: listing and reading them after the main content
  // was written would match `--query` against migrated content, and a story a
  // release only unpublishes reads as its main content.
  const rollbackFile = {
    space: options.space,
    path: options.path,
    migrationTimestamp: timestamp,
    migrationNames: migrationFiles.map((file) => file.name),
  };
  for (const release of [...releases, undefined]) {
    // Recorded before the main content is written, so a rollback of a run
    // interrupted there still knows which stories each release replaces once
    // deployed. A release pass that stopped may not have listed them all.
    if (release === undefined && !options.dryRun && coverage.length > 0) {
      await saveRollbackReleases({ ...rollbackFile, releases: coverage });
    }
    // Named above the bars: in their titles, a long release name pushes the
    // counts past the edge of the terminal.
    if (releases.length > 0) {
      ui.info(
        `${options.dryRun ? "Checking" : "Migrating"} ${release ? `the content of ${releaseLabel(release)}` : "the main content"}:`,
      );
    }
    const results = await runMigrationFunctionsOnVersion({
      ...options,
      release,
      timestamp,
      failedStories,
    });
    if (release) coverage.push({ id: release.id, stories: results.listed });
    addCounts(fetchResults, results.fetchResults);
    addCounts(migrationResults, results.migrationResults);
    addCounts(updateResults, results.updateResults);
    if (results.fatalError) {
      fatalError = results.fatalError;
      break;
    }
  }
  if (!options.dryRun && coverage.length > 0) {
    await removeRollbackFileWithoutStories(rollbackFile);
  }

  // The error block below names the failure that stopped the run.
  const listedFailures = failedStories.filter((story) => story.error !== fatalError?.message);
  if (listedFailures.length > 0) {
    ui.list(listFailedStories(listedFailures));
  }
  // The list above is capped, so point to where every failed story is.
  // Without a report or log file, the list is all there is.
  const fullListPath = reporter.enabled
    ? reporter.filePath
    : logger.transports.find((transport) => transport instanceof FileTransport)?.filePath;

  logger.info("Migration finished", {
    fetchResults,
    migrationResults,
    updateResults,
  });
  reporter.addSummary("fetchResults", fetchResults);
  reporter.addSummary("migrationResults", migrationResults);
  reporter.addSummary("updateResults", updateResults);
  if (failedStories.length > 0) {
    reporter.addMeta("failedStories", failedStories);
  }
  try {
    reporter.finalize(fatalError ?? undefined);
    // Only now does the report the path may point to exist.
    if (failedStories.length > 0 && fullListPath) {
      ui.info(`All failed stories are listed in ${fullListPath}`);
    }
  } catch (error) {
    if (!fatalError) {
      throw error;
    }
    // Report the write failure without hiding the error that stopped the run.
    handleError(error as Error, verbose);
  }

  if (fatalError) {
    handleError(fatalError, verbose);
    return { stopped: true };
  }
  process.exitCode = failedStories.length > 0 ? EXIT_CODE_RUNTIME_ERROR : 0;
  return { stopped: false };
}

const runCmd = migrationsCommand
  .command("run [name]")
  .description(
    "Run migrations: the migration functions of a component and the content migration with that id, or all of them",
  )
  .option(
    "--fi, --filter <filter>",
    "glob filter on migration function file names and content migration ids",
  )
  .option("-d, --dry-run", "Preview changes without applying them to Storyblok")
  .option(
    "-q, --query <query>",
    'Filter stories by content attributes using Storyblok filter query syntax. Example: --query="[highlighted][in]=true"',
  )
  .option("--starts-with <path>", 'Filter stories by path. Example: --starts-with="en/blog/"')
  .option(
    "--publish <publish>",
    "Options for publication mode: all | published | published-with-changes",
  )
  .option(
    "--schema <entry-file>",
    "schema entry file, as it stood before the content migration, to check the migration's blocks and fields against",
  )
  .option(
    "--no-validate",
    "skip checking each content migration against its .before.ts schema snapshot",
  )
  .option(
    "--releases <releases>",
    'migrate the content of pending releases too: "all", or a comma-separated list of release IDs',
  )
  .option(
    "--allow-pending-releases",
    "run although releases are pending that --releases doesn't select; their content is not migrated",
  )
  .option("-f, --from <from>", "source space id")
  .option("-s, --space <space>", "space ID");

runCmd.action(async (name: string | undefined, options: MigrationsRunOptions, command: Command) => {
  const ui = getUI();
  const logger = getLogger();

  ui.title(
    `${commands.MIGRATIONS}`,
    colorPalette.MIGRATIONS,
    name ? `Running migrations for ${name}...` : "Running migrations...",
  );
  logger.info("Migration started");

  if (options.dryRun) {
    ui.warn(`DRY RUN MODE ENABLED: No changes will be made.\n`);
    logger.warn("Dry run mode enabled");
  }

  const { space, path, verbose } = command.optsWithGlobals();
  const { state } = session();

  if (!requireAuthentication(state, verbose)) {
    return;
  }
  if (!space) {
    handleError(
      new CommandError(`Please provide the space as argument --space YOUR_SPACE_ID.`),
      verbose,
    );
    return;
  }

  const {
    filter,
    from,
    dryRun = false,
    query,
    startsWith,
    publish,
    schema: schemaEntry,
    validate,
    allowPendingReleases,
    releases: releasesOption,
  } = options;
  const fromSpace = from || space;

  let releaseSelection: ReleaseSelection | undefined;
  try {
    releaseSelection =
      releasesOption === undefined ? undefined : parseReleaseSelection(releasesOption);
  } catch (error) {
    handleError(error as Error, verbose);
    return;
  }

  if (publish !== undefined && !isPublishMode(publish)) {
    handleError(
      new CommandError(`Invalid --publish "${publish}". Use one of: ${PUBLISH_MODES.join(", ")}.`),
      verbose,
    );
    return;
  }

  if (from) {
    ui.info(
      `Running migrations ${chalk.bold("from")} space ${chalk.hex(colorPalette.MIGRATIONS)(fromSpace)} ${chalk.bold("on")} space ${chalk.hex(colorPalette.MIGRATIONS)(space)}`,
    );
    ui.br();
  }

  try {
    await warnAboutMisnamedMigrations(migrationsDirectory(path, fromSpace));
    const spinner = ui.createSpinner(`Fetching migration files and stories...`);

    const selected = await selectMigrations({ space: fromSpace, path, name, filter });
    const total = selected.functions.length + selected.content.length;

    if (total === 0 && name) {
      spinner.failed(`No migration found for "${name}".`);
      const available = (await discoverContentMigrations(migrationsDirectory(path, fromSpace))).map(
        (migration) => migration.id,
      );
      throw new CommandError(
        `No migration functions for component "${name}" and no content migration "${name}" in space "${fromSpace}".${
          available.length > 0 ? ` Available content migrations: ${available.join(", ")}.` : ""
        }`,
      );
    }

    if (total === 0) {
      spinner.failed(
        `No migration files found${name ? ` for "${name}"` : ""}${filter ? ` matching filter "${filter}"` : ""} in space "${fromSpace}".`,
      );
      logger.warn("No migration files found");
      logger.info("Migration finished");
      return;
    }

    // Spinner doesn't have update method, so we'll stop and start a new one
    spinner.succeed(`Found ${total} migration files.`);

    // Checked before any write, so a mismatch stops migration functions too.
    if (selected.content.length > 0 || schemaEntry) {
      await assertContentMigrationsMatchSchema({
        migrations: selected.content,
        schemaEntry,
        validate,
      });
    }
    const components = selected.content.some((entry) => entry.migration.ops.length > 0)
      ? await fetchSpaceBlocks(space)
      : [];

    const { selected: releases } = await guardPendingReleases(space, {
      command: "run",
      allow: allowPendingReleases,
      warnOnly: dryRun,
      select: releaseSelection,
    });
    if (releases.length > 0) {
      ui.info(
        `${dryRun ? "Checking" : "Migrating"} the content of ${plural(releases.length, "pending release", "pending releases")} too:\n${releases
          .map((release) => `  - ${release.name} (${release.id})`)
          .join("\n")}`,
      );
    }

    const scope = buildStoryScopeParams({ startsWith, query });

    if (selected.functions.length > 0) {
      const { stopped } = await runMigrationFunctions({
        migrationFiles: selected.functions,
        space,
        fromSpace,
        path,
        componentName: name,
        scope,
        publish,
        dryRun,
        verbose,
        releases,
      });
      if (stopped) {
        return;
      }
    }

    if (selected.content.length > 0) {
      await applyContentMigrations({
        space,
        path,
        migrations: selected.content,
        dryRun,
        publish,
        scope,
        components,
        releases,
      });
    }
  } catch (error) {
    handleError(toMigrationCommandError(error), verbose);
  }
});
