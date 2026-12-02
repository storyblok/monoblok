import { pipeline } from "node:stream/promises";
import type { Story } from "../constants";
import { colorPalette, commands, directories } from "../../../constants";
import { session } from "../../../session";
import { storiesCommand } from "../command";
import { resolveCommandPath } from "../../../utils/filesystem";
import { getUI } from "../../../lib/ui";
import { getLogger } from "../../../lib/logger/logger";
import { getReporter } from "../../../lib/reporter/reporter";
import {
  fetchStoriesStream,
  fetchStoryStream,
  makeWriteStoryFSTransport,
  writeStoryStream,
} from "../streams";
import { buildStoryScopeParams } from "../query-params";
import { requireAuthentication } from "../../../utils/auth";
import { isFatalCredentialError } from "../../../utils/error/api-error";
import { handleError, toError } from "../../../utils/error/error";
import { CommandError } from "../../../utils/error/command-error";

/** Requests a stopped run never sent: the rest of the total. */
const countNotSent = ({
  total,
  succeeded,
  failed,
}: {
  total: number;
  succeeded: number;
  failed: number;
}): number => Math.max(0, total - succeeded - failed);

const formatNotSent = (count: number): string => (count > 0 ? `, ${count} not sent` : "");

const pullCmd = storiesCommand
  .command("pull")
  .option("-s, --space <space>", "space ID")
  .option("-d, --dry-run", "Preview changes without applying them to Storyblok")
  .option(
    "-q, --query <query>",
    'Filter stories by content attributes using Storyblok filter query syntax. Example: --query="[highlighted][in]=true"',
  )
  .option("--starts-with <path>", 'Filter stories by path. Example: --starts-with="en/blog/"')
  .description(`Download your space's stories as separate json files.`);

pullCmd.action(async (options, command) => {
  const ui = getUI();
  const logger = getLogger();
  const reporter = getReporter();

  ui.title(`${commands.STORIES}`, colorPalette.STORIES, "Pulling stories...");
  logger.info("Pulling stories started");

  if (options.dryRun) {
    ui.warn(`DRY RUN MODE ENABLED: No changes will be made.\n`);
    logger.warn("Dry run mode enabled");
  }

  const { space, path: basePath, verbose } = command.optsWithGlobals();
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

  const summary = {
    fetchStoryPages: { total: 0, succeeded: 0, failed: 0 },
    fetchStories: { total: 0, succeeded: 0, failed: 0 },
    save: { total: 0, succeeded: 0, failed: 0 },
  };
  // The first credential failure stops the listing and the fetches still queued or in flight.
  const credentialFailure = new AbortController();
  const stopOnCredentialFailure = (error: Error): void => {
    if (isFatalCredentialError(error)) {
      credentialFailure.abort(error);
    }
  };
  try {
    const fetchStoryPagesProgress = ui.createProgressBar({
      title: "Fetching Story Pages...".padEnd(23),
    });
    const fetchStoriesProgress = ui.createProgressBar({ title: "Fetching Stories...".padEnd(23) });
    const saveProgress = ui.createProgressBar({ title: "Saving Stories...".padEnd(23) });
    await pipeline(
      fetchStoriesStream({
        spaceId: space,
        params: buildStoryScopeParams({
          startsWith: options.startsWith,
          query: options.query,
        }),
        setTotalPages: (totalPages) => {
          summary.fetchStoryPages.total = totalPages;
          fetchStoryPagesProgress.setTotal(totalPages);
        },
        setTotalStories: (total) => {
          summary.fetchStories.total = total;
          summary.save.total = total;
          fetchStoriesProgress.setTotal(total);
          saveProgress.setTotal(total);
        },
        onIncrement: () => {
          fetchStoryPagesProgress.increment();
        },
        onPageSuccess: (page, total) => {
          logger.info(`Fetched stories page ${page} of ${total}`);
          summary.fetchStoryPages.succeeded += 1;
        },
        onPageError: (error, page, total) => {
          summary.fetchStoryPages.failed += 1;
          if (credentialFailure.signal.aborted) {
            return;
          }
          handleError(error, verbose, { page, total });
          stopOnCredentialFailure(error);
        },
        signal: credentialFailure.signal,
      }),
      fetchStoryStream({
        spaceId: space,
        signal: credentialFailure.signal,
        onIncrement: () => {
          fetchStoriesProgress.increment();
        },
        onStorySuccess: (story) => {
          logger.info("Fetched story", { storyId: story.id });
          summary.fetchStories.succeeded += 1;
        },
        onStoryError: (error, story) => {
          // A fetch the stop reached before it was sent rejects with the stop's reason.
          if (error === credentialFailure.signal.reason) {
            return;
          }
          summary.save.total -= 1;
          saveProgress.setTotal(summary.save.total);
          summary.fetchStories.failed += 1;
          if (credentialFailure.signal.aborted) {
            return;
          }
          handleError(error, verbose, { storyId: story.id });
          stopOnCredentialFailure(error);
        },
      }),
      writeStoryStream({
        transports: {
          writeStory: options.dryRun
            ? async (story: Story) => story
            : makeWriteStoryFSTransport({
                directoryPath: resolveCommandPath(directories.stories, space, basePath),
              }),
        },
        onIncrement: () => {
          saveProgress.increment();
        },
        onStorySuccess: (story) => {
          logger.info("Saved story", { storyId: story.id });
          summary.save.succeeded += 1;
        },
        onStoryError: (error, story) => {
          summary.save.failed += 1;
          handleError(error, verbose, { storyId: story.id });
        },
      }),
    );
  } catch (maybeError) {
    handleError(toError(maybeError));
  } finally {
    const stopped = credentialFailure.signal.aborted;
    const pagesNotSent = stopped ? countNotSent(summary.fetchStoryPages) : 0;
    const storiesNotSent = stopped ? countNotSent(summary.fetchStories) : 0;
    summary.save.total -= storiesNotSent;
    logger.info("Pulling stories finished", summary);
    ui.stopAllProgressBars();
    ui.info(
      `Pull results: ${summary.save.total} stories pulled, ${Math.max(summary.fetchStories.failed, summary.save.failed)} stories failed${formatNotSent(storiesNotSent)}`,
    );
    ui.list([
      `Fetching pages: ${summary.fetchStoryPages.succeeded}/${summary.fetchStoryPages.total} succeeded, ${summary.fetchStoryPages.failed} failed${formatNotSent(pagesNotSent)}.`,
      `Fetching stories: ${summary.fetchStories.succeeded}/${summary.fetchStories.total} succeeded, ${summary.fetchStories.failed} failed${formatNotSent(storiesNotSent)}.`,
      `Saving stories: ${summary.save.succeeded}/${summary.save.total} succeeded, ${summary.save.failed} failed.`,
    ]);

    reporter.addSummary("fetchStoryPagesResults", summary.fetchStoryPages);
    reporter.addSummary("fetchStoriesResults", summary.fetchStories);
    reporter.addSummary("saveResults", summary.save);
    reporter.finalize();
  }
});
