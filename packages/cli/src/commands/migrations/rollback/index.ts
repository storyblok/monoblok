import type { Command } from "commander";
import type { StoryUpdate } from "../../../types";
import { colorPalette, commands } from "../../../constants";
import { CommandError, handleError, requireAuthentication, toError } from "../../../utils";
import { migrationsCommand } from "../command";
import { session } from "../../../session";
import { isRollbackFile, readRollbackFile } from "./actions";
import {
  guardPendingReleases,
  plural,
  releaseHolds,
  releaseLabel,
  toMigrationCommandError,
} from "../content-migrations";
import { rollbackContentMigrationRun } from "./undo-content-migration";
import { resolveCoveredReleases, restoreTargets } from "./releases";
import { fetchStory, updateStory } from "../../stories/actions";
import { getUI } from "../../../lib/ui";
import { getLogger } from "../../../lib/logger/logger";
import chalk from "chalk";

const rollbackCmd = migrationsCommand
  .command("rollback [run]")
  .description(
    "Roll back a migration run: a recorded run id or a rollback file name, defaulting to the most recent recorded content migration run with changes not yet rolled back",
  )
  .option("-s, --space <space>", "space ID")
  .option("--force", "overwrite blocks with fields changed since a recorded run")
  .option(
    "--allow-pending-releases",
    "roll back although releases are pending that the run didn't migrate, or that now hold stories the run changed; their content is not restored",
  );

rollbackCmd.action(async (run: string | undefined, _options: unknown, command: Command) => {
  const ui = getUI();
  const logger = getLogger();

  ui.title(
    `${commands.MIGRATIONS}`,
    colorPalette.MIGRATIONS,
    run
      ? `Rolling back ${chalk.hex(colorPalette.MIGRATIONS)(run)}...`
      : "Rolling back the most recent migration run...",
  );

  const { space, path, verbose, force, allowPendingReleases } = command.optsWithGlobals();

  logger.info("Migration rollback started", {
    run,
    space,
    path,
  });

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

  // Recorded runs are rolled back block by block, rollback files story by story.
  if (!run || !(await isRollbackFile({ space, path, name: run }))) {
    try {
      await rollbackContentMigrationRun({
        space,
        path,
        id: run,
        force: Boolean(force),
        allowPendingReleases: Boolean(allowPendingReleases),
      });
    } catch (maybeError) {
      handleError(toMigrationCommandError(maybeError), verbose);
    }
    logger.info("Migration rollback finished", { run, space });
    return;
  }
  const migrationFile = run;

  try {
    // Read the rollback data
    const rollbackData = await readRollbackFile({
      space,
      path,
      migrationFile,
    });

    const coverage =
      rollbackData.releases ??
      [...new Set(rollbackData.stories.flatMap(({ releaseId }) => releaseId ?? []))].map((id) => ({
        id,
        stories: rollbackData.stories.flatMap((line) =>
          line.releaseId === id ? [line.storyId] : [],
        ),
      }));
    const { pending } = await guardPendingReleases(space, {
      command: "rollback",
      allow: allowPendingReleases,
      covered: coverage.map(({ id }) => id),
    });
    const releases = await resolveCoveredReleases(space, {
      coverage,
      pending,
      changed: new Set(
        rollbackData.stories.flatMap(({ storyId, releaseId }) =>
          releaseId === undefined ? [storyId] : [],
        ),
      ),
      knowsHeldStories: rollbackData.releases !== undefined,
      allow: Boolean(allowPendingReleases),
    });
    const { targets, unchecked } = restoreTargets(
      rollbackData.stories,
      ({ storyId, releaseId }) => ({ story: storyId, release: releaseId }),
      releases,
    );

    const rollbackSummary = {
      total: rollbackData.stories.length,
      succeeded: 0,
      failed: unchecked,
      /** Story versions with nothing to restore, left out with a warning. */
      skipped: rollbackData.stories.length - targets.length - unchecked,
    };

    /** Stories a deleted release held, restored without publishing them, by release. */
    const draftsOnly = new Map<number, number[]>();
    // Restore each story to its original state
    for (const { version: story, release: releaseId } of targets) {
      const release = pending?.find(({ id }) => id === releaseId) ?? releaseId;
      const inRelease = release === undefined ? "" : ` in ${releaseLabel(release)}`;
      const storyName = `${chalk.hex(colorPalette.PRIMARY)(story.name || story.storyId)}${inRelease}`;
      // A write applies the name to the story itself, a release's write too,
      // so a release's version keeps the story's current name.
      let name = story.name;
      if (releaseId !== undefined) {
        // A write to a story the release no longer holds would add it back.
        let held: boolean;
        try {
          const current = await fetchStory(space, story.storyId, { release: releaseId });
          held = current !== undefined && releaseHolds(current, releaseId);
          if (current) name = current.name;
        } catch (maybeError) {
          rollbackSummary.failed += 1;
          ui.warn(`Failed to restore story ${storyName}: ${toError(maybeError).message}`);
          continue;
        }
        if (!held) {
          rollbackSummary.skipped += 1;
          ui.warn(`Skipped story ${storyName}: the release no longer holds it.`);
          continue;
        }
      }
      const spinner = ui.createSpinner(`Restoring story ${storyName}...`);
      try {
        const payload: {
          story: StoryUpdate;
          force_update?: string;
          publish?: number;
          release_id?: number;
        } = {
          story: {
            content: story.content,
            name,
          },
          force_update: "1",
          ...(releaseId === undefined ? {} : { release_id: releaseId }),
        };

        // Only restore publication status if it was saved in the rollback data
        // For backwards compatibility, we check if the published status exists in the rollback data
        // A deleted release may have been deployed and made other content live.
        const goneReleases =
          story.releaseId === undefined ? releases.replacing(story.storyId).gone : [];
        const mayHaveBeenDeployed = goneReleases.length > 0;
        for (const id of goneReleases) {
          draftsOnly.set(id, [...(draftsOnly.get(id) ?? []), story.storyId]);
        }
        if (
          story.releaseId === undefined &&
          !mayHaveBeenDeployed &&
          story.published !== undefined &&
          story.unpublished_changes !== undefined
        ) {
          // If the story was originally published without changes, publish it
          if (story.published && !story.unpublished_changes) {
            payload.publish = 1;
          }
          // Otherwise, don't publish (let it remain as draft or with unpublished changes)
        }

        await updateStory(space, story.storyId, payload);
        rollbackSummary.succeeded += 1;
        spinner.succeed(
          `Restored story ${storyName} - Completed in ${spinner.elapsedTime.toFixed(2)}ms`,
        );

        logger.info("Story restored", {
          storyId: story.storyId,
          releaseId,
          migrationFile,
          space,
        });
      } catch (maybeError) {
        const error = toError(maybeError);
        rollbackSummary.failed += 1;
        spinner.failed(`Failed to restore story ${storyName}: ${(error as Error).message}`);
        logger.error("Failed to restore story", {
          storyId: story.storyId,
          migrationFile,
          space,
          error,
        });
      }
    }

    for (const [release, stories] of draftsOnly) {
      ui.warn(
        `Release ${release} may have been deployed before it was deleted, so the stories it held were rolled back as drafts and their published version was left as it is. Story ids: ${stories.join(", ")}`,
      );
    }

    logger.info("Migration rollback finished", {
      migrationFile,
      space,
      results: rollbackSummary,
    });
    ui.info(
      `Rolled back ${plural(rollbackSummary.succeeded, "story", "stories")} of ${chalk.bold(migrationFile)}${rollbackSummary.skipped > 0 ? `; ${plural(rollbackSummary.skipped, "story", "stories")} skipped` : ""}${rollbackSummary.failed > 0 ? `; ${plural(rollbackSummary.failed, "story", "stories")} failed` : ""}.`,
    );
    if (rollbackSummary.failed > 0) {
      handleError(
        new CommandError(
          `${plural(rollbackSummary.failed, "story", "stories")} could not be rolled back. See the errors above, fix the cause, then run "storyblok migrations rollback ${migrationFile}" again. It restores every story in the file, overwriting changes made since the run.`,
        ),
        verbose,
      );
    }
  } catch (error) {
    handleError(
      new CommandError(`Failed to rollback migration: ${(error as Error).message}`),
      verbose,
    );
  }
});
