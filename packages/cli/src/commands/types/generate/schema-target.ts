import { existsSync } from "node:fs";
import { dirname, join, relative } from "pathe";

import { colorPalette, commands } from "../../../constants";
import { CommandError, handleError, requireAuthentication, toError } from "../../../utils";
import { resolvePath } from "../../../utils/filesystem";
import { getLogger } from "../../../lib/logger/logger";
import type { CLISpinner } from "../../../lib/ui";
import { getUI } from "../../../lib/ui";
import { session } from "../../../session";
import {
  DEFAULT_COMPONENT_TYPES_FILENAME,
  DEFAULT_SCHEMA_TYPES_FILENAME,
  type GenerateTypesOptions,
} from "./constants";
import { toDeclarationFileName } from "./filename";
import {
  assertNoLegacyFlags,
  generateSchemaTypes,
  type GenerateSchemaTypesResult,
} from "./schema-types";

export interface SchemaTargetCommandOptions {
  /** Command options, including the legacy-only flags this mode rejects. */
  options: GenerateTypesOptions;
  /** Global options resolved from Commander and the config file. */
  globals: {
    space?: string;
    path?: string;
    filename?: string;
    separateFiles?: boolean;
    verbose?: boolean;
  };
  /**
   * Commander's per-option source lookup, used to tell a flag the user typed
   * from one their config file set. See {@link assertNoLegacyFlags}.
   */
  getOptionValueSource?: (attributeName: string) => string | undefined;
}

/**
 * Advises how to fix unmapped `custom` field types, given where this run looked
 * for field plugins.
 *
 * Names the module actually in use, or the path this run searched. `--path` moves
 * the convention path, so the default would point at the wrong file. The three
 * cases need genuinely different advice: add a declaration to a module already
 * wired up, rename an export in a module that is already at the right path, or
 * create one.
 */
function unmappedRemedy(fieldPlugins: GenerateSchemaTypesResult["fieldPlugins"]): string {
  const where = relative(process.cwd(), fieldPlugins.path);

  if (fieldPlugins.resolved) {
    return `Declare them with defineFieldPlugin in ${where}.`;
  }

  if (fieldPlugins.reason === "unloadable") {
    return `${where} failed to load, so its declarations were not read: ${fieldPlugins.loadError ?? "unknown error"}. Fix the error, or point --field-plugins at another module.`;
  }

  if (fieldPlugins.reason === "unusable") {
    return `${where} exports neither a \`schema\` (a defineSchema result with fieldPlugins) nor a \`fieldPlugins\` record, so its declarations were not read.${
      fieldPlugins.nearMissExport === undefined
        ? ""
        : ` Found \`${fieldPlugins.nearMissExport}\`, which looks like one: rename it to \`schema\` or \`fieldPlugins\`.`
    }`;
  }

  return `Declare them with defineFieldPlugin and point --field-plugins at the module (or place it at ${where}).`;
}

/**
 * Whether `@storyblok/schema` resolves from `cwd`, looking in each ancestor's
 * `node_modules` the way Node does. Checked on disk rather than with
 * `require.resolve`, which would answer for the CLI's own dependencies.
 */
function isSchemaPackageInstalled(cwd: string): boolean {
  let dir = cwd;
  while (true) {
    if (existsSync(join(dir, "node_modules", "@storyblok", "schema", "package.json"))) {
      return true;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return false;
    }
    dir = parent;
  }
}

/**
 * The `--filename` this target honours.
 *
 * `filename` is the one option both targets share with a different default, so
 * a config file's `filename` (set with the classic target in mind, as the config
 * docs show) would make both write the same file, each silently overwriting the
 * other. It is ignored here unless the config also sets `target: "schema"`, in
 * which case it was chosen for this target. A `--filename` typed on the command line always
 * applies. Without `getOptionValueSource` every value counts as typed.
 *
 * @returns the file name to use, or `undefined` for the default.
 */
function resolveFilename(
  filename: string | undefined,
  getOptionValueSource?: (attributeName: string) => string | undefined,
): string | undefined {
  const fromConfig = (name: string) => getOptionValueSource?.(name) === "config";
  return fromConfig("filename") && !fromConfig("target") ? undefined : filename;
}

/**
 * Runs `types generate --target schema`: fetches the space's components and
 * writes schema-derived types.
 *
 * Owns the user-facing output for this mode so the command action stays a thin
 * branch. Errors are handled here rather than rethrown, matching the legacy
 * path's behaviour.
 */
export async function runSchemaTargetTypes({
  options,
  globals,
  getOptionValueSource,
}: SchemaTargetCommandOptions): Promise<void> {
  const { space, path, separateFiles, verbose } = globals;
  const ui = getUI();
  const logger = getLogger();
  const { state } = session();
  ui.title(`${commands.TYPES}`, colorPalette.TYPES, "Generating types from schema...");
  logger.info("Generating schema types started", { space });

  // Unlike the legacy generator, this mode reads the space through the
  // Management API rather than from pulled files.
  if (!requireAuthentication(state, verbose)) {
    return;
  }

  let spinner: CLISpinner | undefined;
  try {
    const ignoredFromConfig = assertNoLegacyFlags(options, getOptionValueSource);
    if (ignoredFromConfig.length > 0) {
      ui.warn(
        `Ignoring ${ignoredFromConfig.join(", ")} from your config file: ` +
          "not supported with --target schema.",
      );
    }
    if (!space) {
      throw new CommandError("Please provide the space as argument --space SPACE_ID.");
    }
    const filename = resolveFilename(globals.filename, getOptionValueSource);
    if (filename === undefined && globals.filename !== undefined) {
      ui.warn(
        `Ignoring filename \`${globals.filename}\` from your config file: the classic target writes ` +
          `there too, and each would overwrite the other. Writing ${toDeclarationFileName(DEFAULT_SCHEMA_TYPES_FILENAME)} ` +
          'instead. Pass --filename, or set target: "schema" in the same config, to use it with --target schema.',
      );
    }
    // Only the legacy generator's own file name is a collision. Warning on every
    // --filename told users their own path clashed with a file nothing writes.
    if (
      filename !== undefined &&
      toDeclarationFileName(filename) === toDeclarationFileName(DEFAULT_COMPONENT_TYPES_FILENAME)
    ) {
      ui.warn(
        `--filename is set to \`${toDeclarationFileName(filename)}\`, which is also where the legacy ` +
          "generator writes. Regenerating with --target classic and --target schema will overwrite one with the " +
          `other. Leave it unset to write to ${toDeclarationFileName(DEFAULT_SCHEMA_TYPES_FILENAME)} instead.`,
      );
    }

    spinner = ui.createSpinner("Generating types...");
    const result = await generateSchemaTypes({
      space,
      cwd: process.cwd(),
      path,
      outputDir: resolvePath(path, join("types", space)),
      filename: filename ?? DEFAULT_SCHEMA_TYPES_FILENAME,
      separateFiles,
      typePrefix: options.typePrefix,
      typeSuffix: options.typeSuffix,
      fieldPluginsPath: options.fieldPlugins,
    });
    spinner.succeed("Generated types");
    logger.info("Generating schema types finished", {
      space,
      files: result.files.length,
      prunedFiles: result.prunedFiles.length,
    });

    result.files.forEach((file) => ui.ok(file));
    if (result.prunedFiles.length > 0) {
      // Says so rather than deleting silently: these are files a previous run
      // wrote, so their disappearance would otherwise look like data loss.
      const count = `${result.prunedFiles.length} block type ${result.prunedFiles.length === 1 ? "file" : "files"}`;
      ui.info(
        separateFiles
          ? `Removed ${count} for components that no longer exist.`
          : `Removed ${count} from a previous --separate-files run.`,
      );
    }
    if (result.unmappedFieldTypes.length > 0) {
      ui.warn(
        `No field plugin registered for: ${result.unmappedFieldTypes.join(", ")}. ` +
          `These custom fields fall back to an untyped value. ${unmappedRemedy(result.fieldPlugins)}`,
      );
    }
    if (!isSchemaPackageInstalled(process.cwd())) {
      ui.info(
        "The generated types import from `@storyblok/schema`. Install it as a dev dependency: `npm i -D @storyblok/schema`.",
      );
    }
    ui.br();
  } catch (error) {
    spinner?.failed(`Failed to generate types for space ${space}`);
    ui.br();
    logger.error("Generating schema types failed", { error: toError(error) });
    handleError(toError(error), verbose);
  }
}
