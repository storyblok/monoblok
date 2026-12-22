import { Option } from "commander";
import { colorPalette, commands } from "../../../constants";
import { session } from "../../../session";
import { storiesCommand } from "../command";
import { parseLimit } from "../../../lib/pipe";
import { getUI } from "../../../lib/ui";
import { getLogger } from "../../../lib/logger/logger";
import { getReporter } from "../../../lib/reporter/reporter";
import { requireAuthentication } from "../../../utils/auth";
import { handleError, toError } from "../../../utils/error/error";
import { CommandError } from "../../../utils/error/command-error";
import {
  assertSupportedOptions,
  buildPublishStatusFilters,
  buildDateFilters,
  buildQueryParams,
  buildWhereFilters,
  parseIssueTypes,
} from "./actions";
import { prepareCapiFilter } from "./pipeline";
import { runFind } from "./run";
import { runCheckReferences } from "./check-references";
import {
  assertSemanticOptions,
  buildStrataQuery,
  parseSemanticLimit,
  resolveSemanticOptions,
  searchStrata,
} from "./semantic";
import type { FindOptions } from "./types";

function collectValues(value: string, previous: string[]): string[] {
  return previous.concat([value]);
}

const findCmd = storiesCommand
  .command("find")
  .description(
    "Find stories matching filters and print them to stdout as JSONL, one story per line, or as a table in a terminal. Filters combine with AND.",
  )
  .argument(
    "[text]",
    "full-text search over story name, slug and content (case-insensitive), or a search by meaning with --mode semantic",
  )
  .option("-s, --space <space>", "space ID")
  .addOption(
    new Option(
      "--mode <mode>",
      "how [text] matches: 'fulltext', or 'semantic' to rank stories by meaning with Strata",
    )
      .choices(["fulltext", "semantic"])
      .default("fulltext"),
  )
  .addOption(
    new Option("--entry-type <type>", "filter by entry type")
      .choices(["all", "story", "folder"])
      .default("all"),
  )
  .option(
    "--starts-with <path>",
    "scope to a story subtree, e.g. 'en/blog'. With --mode semantic, only the default-language slug matches",
  )
  .option(
    "--container-block <name>",
    "stories whose content type (root block) is this component, e.g. 'page'",
  )
  .option(
    "--includes-block <names>",
    "stories containing all of these blocks at any depth, comma-separated",
  )
  .option(
    "-q, --query <query>",
    "filter on root-level content fields with filter_query syntax, e.g. '[category][in]=news'",
  )
  .option(
    "--where <jsonpath>",
    "JSONPath (RFC 9535) filter evaluated locally on each story, repeatable, e.g. \"$..[?(@.component == 'hero')]\" for a hero block at any depth",
    collectValues,
    [],
  )
  .option("--tag <names>", "stories carrying any of these tags, comma-separated")
  .option(
    "--workflow-stage <ids>",
    "stories at any of these workflow stage IDs (numeric), comma-separated",
  )
  .option(
    "--publish-status <statuses>",
    "stories in any of these publish statuses, comma-separated: published, published-with-changes, draft",
  )
  .option(
    "--created <range>",
    "stories created in this date range: a duration like '7d', a date like '2024-06', or a range like '2024-01-01..2024-06-30' (UTC unless an offset is given)",
  )
  .option("--updated <range>", "stories last updated in this date range, e.g. '7d' or '..90d'")
  .option(
    "--last-published <range>",
    "stories last published in this date range, e.g. '2024-06', including ones unpublished since; add --publish-status published for live ones only. Never-published stories never match",
  )
  .option(
    "--first-published <range>",
    "stories first published in this date range, e.g. '2024-07..2024-09'",
  )
  .option(
    "--scheduled [range]",
    "stories with a pending scheduled publish, in any language, optionally in this date range, where durations count forward, e.g. '7d' or '7d..14d'",
  )
  .option(
    "--sort <fields>",
    "order by a story column or 'content.<field>', comma-separated, e.g. 'updated_at:desc' or 'content.title:asc'",
  )
  .option(
    "--limit <n>",
    "stop after this many results. With --mode semantic, 25 by default and at most 100 (50 with --starts-with or --container-block)",
  )
  .option(
    "--references <uuids>",
    "stories that reference all of these story UUIDs, comma-separated",
  )
  .option(
    "--check-references [types]",
    "report stories with broken, unpublished or stale_url references, listed in a `_ref_issues` array on each story, or summarized in an issues column in a terminal. Optionally only these types, comma-separated, e.g. 'broken'",
  )
  .option(
    "--skip-content",
    "skip the per-story content fetch and emit list metadata only (--where then sees metadata only)",
  )
  .option(
    "--capi-filter",
    "evaluate --where against bulk CDN content first and fetch only the matches from MAPI (requires --where)",
  )
  .option(
    "--capi-params <params>",
    "extra CDN query params for --capi-filter, e.g. 'version=published' or 'language=de'",
  );

findCmd.action(async (text: string | undefined, cliOptions: FindOptions, command) => {
  const ui = getUI();
  const logger = getLogger();
  const reporter = getReporter();

  ui.title(`${commands.STORIES}`, colorPalette.STORIES, "Finding stories...");
  logger.info("Finding stories started", { text, ...cliOptions });

  const { space, verbose } = command.optsWithGlobals();
  const { state } = session();

  if (!requireAuthentication(state, verbose)) {
    return;
  }
  if (!space) {
    handleError(
      new CommandError("Please provide the space as argument --space YOUR_SPACE_ID."),
      verbose,
    );
    return;
  }

  const semantic = cliOptions.mode === "semantic";

  try {
    let options = cliOptions;
    if (semantic) {
      const resolved = resolveSemanticOptions(command, cliOptions);
      options = resolved.options;
      if (resolved.ignored.length > 0) {
        logger.info("Ignoring config values semantic mode cannot take", {
          ignored: resolved.ignored,
        });
        ui.info(
          `Ignoring config values that --mode semantic cannot take: ${resolved.ignored.join(", ")}.`,
        );
      }
    }
    // Validate and compile everything before the first request, so a bad flag or
    // a malformed JSONPath fails as a usage error instead of mid-stream.
    if (semantic) {
      assertSemanticOptions(text, options);
    }
    assertSupportedOptions(options);
    const strataQuery = semantic && text ? buildStrataQuery(text, options) : undefined;
    // One clock for every date flag, so `--created 7d --updated 7d` share a "now".
    const now = new Date();
    // In semantic mode the text, the path prefix, and the content type all went
    // to Strata, so the listing of its matches does not repeat them.
    const params = semantic
      ? buildQueryParams(
          undefined,
          { ...options, startsWith: undefined, containerBlock: undefined },
          now,
        )
      : buildQueryParams(text, options, now);
    // Decidable from the listing alone, so they narrow before any content is fetched.
    const preContentFilters = [
      ...buildPublishStatusFilters(options),
      ...buildDateFilters(options, now),
    ];
    const whereFilters = buildWhereFilters(options.where);
    // Semantic mode has a default and a ceiling of its own: Strata's page.
    const semanticLimit = strataQuery ? parseSemanticLimit(options.limit, strataQuery) : undefined;
    const limit = semanticLimit
      ? semanticLimit.limit
      : parseLimit(options.limit, (message) => new CommandError(message));
    const issueTypes = parseIssueTypes(options.checkReferences);

    const context = { spaceId: space, params, ui, logger, reporter, verbose };

    if (strataQuery) {
      const search = await searchStrata({
        spaceId: space,
        query: strataQuery,
        ui,
      });
      // Hydrating Strata's matches is one listing request: at most 100 stories.
      await runFind({
        ...context,
        params: { ...params, by_ids: [...search.ranking.keys()].join(",") },
        preContentFilters,
        filters: whereFilters,
        skipContent: options.skipContent === true,
        limit,
        limitIsDefault: semanticLimit?.isDefault,
        semantic: search,
      });
      return;
    }

    const capi = options.capiFilter
      ? await prepareCapiFilter({
          spaceId: space,
          region: state.region,
          capiParams: options.capiParams,
          // The reference scan reads every story in scope, so there is nothing to
          // prune for: the stage runs purely as a bulk content source.
          filters: issueTypes ? [] : whereFilters,
          attachContent: issueTypes !== undefined,
          ui,
        })
      : undefined;

    if (issueTypes) {
      await runCheckReferences({
        ...context,
        preContentFilters,
        whereFilters,
        issueTypes,
        limit,
        capi,
      });
    } else {
      await runFind({
        ...context,
        preContentFilters,
        filters: whereFilters,
        skipContent: options.skipContent === true,
        limit,
        capi,
      });
    }
  } catch (maybeError) {
    handleError(toError(maybeError), verbose);
  }
});
