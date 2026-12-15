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
    "roll back although releases are pending that the run didn't migrate; their content is not restored",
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

    const { pending, deployed } = await guardPendingReleases(space, {
      command: "rollback",
      allow: allowPendingReleases,
      covered: rollbackData.stories.flatMap(({ releaseId }) =>
        releaseId === undefined ? [] : [releaseId],
      ),
    });

    const rollbackSummary = {
      total: rollbackData.stories.length,
      succeeded: 0,
      failed: 0,
      /** Versions of stories that a release deployed or deleted since the run left nothing to restore in. */
      skipped: 0,
    };
    const knownReleases = [...(pending ?? []), ...(deployed ?? [])];
    /** Stories whose main content a release deployed since the run replaced, by story id. */
    const replacedByRelease = new Map(
      rollbackData.stories.flatMap(({ storyId, releaseId }) => {
        const release = deployed?.find(({ id }) => id === releaseId);
        return release ? [[storyId, release] as const] : [];
      }),
    );
    const replacedStories: string[] = [];

    /**
     * Why a line of the file is left as it is. Deploying a release made its
     * content the story's, so restoring the story would discard it, and a
     * write to a story a release doesn't hold adds it to the release.
     */
    async function skipReason(story: (typeof rollbackData.stories)[number]) {
      const { storyId, releaseId } = story;
      if (releaseId === undefined) {
        const release = replacedByRelease.get(storyId);
        return (
          release &&
          `${releaseLabel(release)} replaced its content when it was deployed since the run, so restoring it would discard what the release deployed`
        );
      }
      if (deployed?.some(({ id }) => id === releaseId)) {
        return "the release was deployed since the run";
      }
      if (!pending?.some(({ id }) => id === releaseId)) {
        return "the release no longer exists";
      }
      const current = await fetchStory(space, storyId, { release: releaseId });
      return current && releaseHolds(current, releaseId)
        ? undefined
        : "the release no longer holds it";
    }

    // Restore each story to its original state
    for (const story of rollbackData.stories) {
      const { releaseId } = story;
      const release = knownReleases.find(({ id }) => id === releaseId) ?? releaseId;
      const inRelease = release === undefined ? "" : ` in ${releaseLabel(release)}`;
      const storyName = `${chalk.hex(colorPalette.PRIMARY)(story.name || story.storyId)}${inRelease}`;
      let skip: string | undefined;
      try {
        skip = await skipReason(story);
      } catch (maybeError) {
        rollbackSummary.failed += 1;
        ui.warn(`Failed to restore story ${storyName}: ${toError(maybeError).message}`);
        continue;
      }
      if (skip) {
        rollbackSummary.skipped += 1;
        if (releaseId === undefined) replacedStories.push(story.name || String(story.storyId));
        ui.warn(`Skipped story ${storyName}: ${skip}.`);
        continue;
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
            name: story.name,
          },
          force_update: "1",
          ...(releaseId === undefined ? {} : { release_id: releaseId }),
        };

        // Only restore publication status if it was saved in the rollback data
        // For backwards compatibility, we check if the published status exists in the rollback data
        if (
          releaseId === undefined &&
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

    logger.info("Migration rollback finished", {
      migrationFile,
      space,
      results: rollbackSummary,
    });
    ui.info(
      `Rolled back ${plural(rollbackSummary.succeeded, "story", "stories")} of ${chalk.bold(migrationFile)}${rollbackSummary.skipped > 0 ? `; ${plural(rollbackSummary.skipped, "story", "stories")} skipped` : ""}${rollbackSummary.failed > 0 ? `; ${plural(rollbackSummary.failed, "story", "stories")} failed` : ""}.`,
    );
    if (replacedStories.length > 0) {
      handleError(
        new CommandError(
          `${plural(replacedStories.length, "story wasn't", "stories weren't")} rolled back, because a release deployed since the run replaced ${replacedStories.length === 1 ? "its" : "their"} content: ${replacedStories.join(", ")}. Restore ${replacedStories.length === 1 ? "it" : "them"} in Storyblok if the deployed content should be discarded.`,
        ),
        verbose,
      );
    }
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
