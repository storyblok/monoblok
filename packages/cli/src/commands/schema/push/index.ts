import { rm } from "node:fs/promises";
import { confirm } from "@inquirer/prompts";
import { Option } from "commander";
import { basename } from "pathe";

import { colorPalette, commands } from "../../../constants";
import {
  CommandError,
  handleError,
  isRecord,
  requireAuthentication,
  toError,
} from "../../../utils";
import { getLogger } from "../../../lib/logger/logger";
import { getReporter } from "../../../lib/reporter/reporter";
import { getUI, stderrPromptContext } from "../../../lib/ui";
import { session } from "../../../session";
import { fileExists, resolvePath } from "../../../utils/filesystem";
import { schemaCommand } from "../command";
import { displayPath } from "../utils";
import type { SchemaPushOptions } from "./constants";
import type { ChangesetData, SchemaData } from "../types";
import { loadSchema } from "../load-schema";
import { diffSchema } from "../diff-schema";
import { fetchRemoteSchema, localToNormalized, remoteToNormalized } from "../actions";
import { buildGroupPathByUuid } from "../folders";
import {
  describeDimensionConflicts,
  describeDuplicateDimensions,
  removedDimensionNames,
} from "../dimensions";
import { buildChangesetEntries, executePush, formatDiffOutput } from "./actions";
import { saveChangeset } from "../changeset";
import { analyzeBreakingChanges } from "./migrations/analyze";
import type { ComponentBreakingChanges } from "./migrations/types";
import {
  migrationTitle,
  renderMigrationCode,
  toMigrationOps,
  writeMigrationFile,
} from "./migrations/generate";
import {
  MIGRATION_FORMATS,
  pendingContentMigrations,
  plural,
  warnJsMigrationsDeprecated,
  writeContentMigration,
} from "../../migrations/content-migrations";
import { writeLocalComponents } from "./write-local-components";
import { detectBlockRenames, withBlockRenames, withRenamedBlocks } from "./block-renames";
import { countStoriesUsing, renameRepair, shellQuote } from "../rename-block";
import type { BlockRename } from "../rename-block";
import { describeFolder, foldersNaming } from "./story-folders";

const describeRename = ({ from, to }: BlockRename): string => `${from} → ${to}`;

/** The ids of the content migrations among `files`, which are named after their id. */
function contentMigrationIds(files: readonly string[]): string[] {
  return files
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".before.ts"))
    .map((file) => basename(file, ".ts"));
}

/** An error's message, after the HTTP status of a failed request. */
function describeError(maybeError: unknown): string {
  const { message } = toError(maybeError);
  const status =
    isRecord(maybeError) && isRecord(maybeError.response) ? maybeError.response.status : undefined;
  return typeof status === "number" && status > 0 ? `HTTP ${status}: ${message}` : message;
}

/**
 * The blocks among `names` the push updated, or the space now holds as the
 * local schema defines them; `undefined` when the space cannot be read. An
 * editor may change a block between the push and this read.
 */
async function pushedBlocks(
  space: string,
  local: SchemaData,
  names: string[],
  updated: ReadonlySet<string>,
): Promise<Set<string> | undefined> {
  try {
    const { remote } = await fetchRemoteSchema(space);
    const diff = diffSchema(remoteToNormalized(remote), localToNormalized(local), {
      compareGroupUuid: true,
    });
    const pending = new Set(
      diff.diffs
        .filter((d) => d.type === "component" && d.action !== "unchanged")
        .map((d) => d.name),
    );
    return new Set(names.filter((name) => updated.has(name) || !pending.has(name)));
  } catch {
    return undefined;
  }
}

schemaCommand
  .command("push <entry-file>")
  .description("Push local TypeScript schema and datasource definitions to a Storyblok space")
  .option("-s, --space <space>", "space ID")
  .option("--dry-run", "Show diffs without applying changes", false)
  .option("--delete", "Delete remote entities not present in local schema", false)
  .option("--force", "With --delete, delete blocks that stories still use", false)
  .option("--migrations", "Generate scaffold migration files for breaking changes", true)
  .addOption(new Option("--no-migrations", "Skip migration generation for breaking changes"))
  // Separate from `--migrations`, which also decides whether schema push asks before
  // generating, so a format can be chosen with or without the questions.
  // @todo(next-major): Remove with the `js` format; always write typed migrations.
  .addOption(
    new Option(
      "--migration-format <format>",
      "js writes one .js migration per block (deprecated), typed one defineMigration file",
    )
      .choices(MIGRATION_FORMATS)
      .default("js"),
  )
  .option(
    "--no-migration-snapshot",
    "With --migration-format typed, skip the migration's .before.ts schema snapshot",
  )
  .option(
    "--write-components",
    "Write component schemas as local JSON files after push (also removes local files for components deleted via --delete)",
    true,
  )
  .addOption(new Option("--no-write-components", "Skip writing local component files"))
  .action(async (entryFile: string, options: SchemaPushOptions, command) => {
    const ui = getUI();
    const logger = getLogger();
    const reporter = getReporter();
    const { space, path: basePath, verbose } = command.optsWithGlobals();
    const { state } = session();

    ui.title(commands.SCHEMA, colorPalette.SCHEMA, "Pushing schema...");
    logger.info("Schema push started", { entryFile, space });

    if (!requireAuthentication(state, verbose)) {
      return;
    }

    if (!space) {
      handleError(
        new CommandError("Please provide the space as argument --space SPACE_ID."),
        verbose,
      );
      return;
    }

    const typed = options.migrationFormat === "typed";
    if (typed && !options.migrations) {
      ui.warn("--migration-format has no effect with --no-migrations.");
    }

    const summary = { total: 0, succeeded: 0, failed: 0 };
    let generatedMigrations: { files: string[]; changes: ComponentBreakingChanges[] } | undefined;
    const runCommand = "migrations run";
    const runMigrations = `storyblok ${runCommand} --space ${space}${basePath ? ` --path ${shellQuote(basePath)}` : ""}`;
    const repairRename = (rename: BlockRename) =>
      renameRepair(rename, { space, path: basePath, schema: entryFile });

    try {
      // 1. Load local schema
      const loadSpinner = ui.createSpinner("Resolving schema...");
      let local: SchemaData;
      try {
        local = await loadSchema(entryFile);
      } catch (maybeError) {
        loadSpinner.failed("Failed to resolve schema");
        handleError(toError(maybeError), verbose);
        return;
      }
      loadSpinner.succeed(
        `Found: ${local.components.length} components, ${local.folders.length} folders, ${local.datasources.length} datasources`,
      );

      const totalLocal = local.components.length + local.datasources.length + local.folders.length;
      if (totalLocal === 0) {
        ui.warn(
          "No components, folders, or datasources found in the entry file. Verify the file exports schema definitions.",
        );
        return;
      }

      // 2. Fetch remote state
      const remoteSpinner = ui.createSpinner(`Fetching remote state from space ${space}...`);
      let remoteResult: Awaited<ReturnType<typeof fetchRemoteSchema>>;
      try {
        remoteResult = await fetchRemoteSchema(space);
      } catch (maybeError) {
        remoteSpinner.failed("Failed to fetch remote schema");
        handleError(toError(maybeError), verbose);
        return;
      }
      const { rawComponents, rawComponentFolders, rawDatasources } = remoteResult;
      let { remote } = remoteResult;
      const migrationTimestamp = new Date().toISOString();

      const writeMigrations = async (changes: ComponentBreakingChanges[]): Promise<string[]> => {
        if (!typed) {
          const files: string[] = [];
          for (const comp of changes) {
            const file = await writeMigrationFile({
              spaceId: space,
              componentName: comp.componentName,
              code: renderMigrationCode(comp.changes),
              timestamp: migrationTimestamp,
              basePath: resolvePath(basePath, ""),
            });
            logger.info("Migration generated", {
              component: comp.componentName,
              path: displayPath(file, basePath),
            });
            files.push(file);
          }
          return files;
        }
        const ops = changes.flatMap((comp) => toMigrationOps(comp.componentName, comp.changes));
        if (ops.length === 0) {
          return [];
        }
        const blocks = changes.map((comp) => comp.componentName);
        const written = await writeContentMigration({
          path: basePath,
          space,
          name: `update-${blocks.join("-")}`,
          title: migrationTitle(changes),
          schemaEntry: entryFile,
          ops,
          // The space renames a block in its stories along with the block, so
          // the migration reads it under its new name.
          before: options.migrationSnapshot
            ? {
                components: withRenamedBlocks(rawComponents, blockRenames),
                folders: rawComponentFolders,
                blocks,
              }
            : undefined,
        });
        const files = [written.migrationPath, written.beforePath].filter(
          (file): file is string => file !== undefined,
        );
        logger.info("Migration generated", {
          components: blocks,
          paths: files.map((file) => displayPath(file, basePath)),
        });
        return files;
      };

      /**
       * The push updates blocks independently, so a failed push can leave some
       * of them updated. Their ops must survive, since a rerun of the push no
       * longer sees their changes, while the ops for the rest are generated again.
       */
      const keepMigrationsForPushedBlocks = async (
        generated: { files: string[]; changes: ComponentBreakingChanges[] },
        pushed: ReadonlySet<string> | undefined,
      ): Promise<string[]> => {
        const listed = (files: string[]) =>
          files.map((file) => `  - ${displayPath(file, basePath)}`).join("\n");
        if (!pushed) {
          ui.warn(
            `The push failed after these migration files were written:\n${listed(generated.files)}\nThe space could not be read to tell which blocks were pushed. Keep the ops for the blocks the push already updated, delete the rest, then run schema push again.`,
          );
          return generated.files;
        }
        const pushedChanges = generated.changes.filter((comp) => pushed.has(comp.componentName));
        // Write the kept ops before removing anything, so a failed write loses no ops.
        const files =
          pushedChanges.length === generated.changes.length
            ? generated.files
            : pushedChanges.length > 0
              ? await writeMigrations(pushedChanges)
              : [];
        const kept = new Set(files);
        await Promise.all(
          generated.files
            .filter((file) => !kept.has(file))
            .map((file) => rm(file, { force: true })),
        );
        if (files.length === 0) {
          ui.warn(
            "The push failed before any block with breaking changes was updated, so no migration was kept. Fix the error and run schema push again.",
          );
          return [];
        }
        ui.warn(
          `The push failed, but it updated ${[...pushed].join(", ")}. The migration for ${pushed.size === 1 ? "it" : "them"} was kept:\n${listed(files)}\nFix the error and run schema push again to generate the migration for the other blocks.`,
        );
        return files;
      };
      /**
       * The space removes a deleted block from the content types of the folders
       * that name it, which lifts the restriction of a folder left without one.
       */
      const warnAboutFoldersNaming = async (deleted: readonly string[]): Promise<void> => {
        if (deleted.length === 0) return;
        try {
          const folders = await foldersNaming(space, new Set(deleted));
          if (folders.length === 0) return;
          const named = deleted.filter((name) =>
            folders.some((folder) => [folder.defaultRoot, ...folder.contentTypes].includes(name)),
          );
          ui.warn(
            `Deleting ${named.join(", ")} removes ${named.length === 1 ? "it" : "them"} from the content types of ${plural(folders.length, "folder", "folders")}: ${folders.map(describeFolder).join(", ")}. A folder left without content types accepts every content type.`,
          );
        } catch (maybeError) {
          const { message } = toError(maybeError);
          logger.warn("Failed to check folders for deleted blocks", {
            deleted: [...deleted],
            error: message,
          });
          ui.warn(
            `The folders that name deleted blocks as content types could not be checked: ${message}`,
          );
        }
      };

      remoteSpinner.succeed(
        `Remote: ${remote.components.size} components, ${remote.datasources.size} datasources`,
      );

      // Read before the push writes a migration of its own.
      const pendingMigrations = await pendingContentMigrations(basePath, space).catch(
        (maybeError: unknown) => {
          logger.warn("Failed to list pending content migrations", {
            error: toError(maybeError).message,
          });
          return [];
        },
      );

      // 3. Diff components, datasources, and folders (component groups).
      // from = remote (base), to = local (target): the diff describes the push.
      // The local DSL opts into group-uuid diffing, so a block that sets
      // `component_group_uuid` explicitly gets its membership pushed.
      const diff = () =>
        diffSchema(remoteToNormalized(remote), localToNormalized(local), {
          compareGroupUuid: true,
        });
      let diffResult = diff();

      // 4. Pair blocks only the space has with blocks only the schema has, so
      // a confirmed rename renames the block in place, along with the stories
      // and folders that use it, instead of creating a new block and leaving
      // the stories on a stale one.
      const blockRenames: BlockRename[] = [];
      const storyCounts = new Map<string, Promise<number>>();
      const storiesUsing = (block: string): Promise<number> => {
        const count = storyCounts.get(block) ?? countStoriesUsing(space, block);
        storyCounts.set(block, count);
        return count;
      };
      const usage = (count: number | undefined) =>
        count === undefined ? "" : ` (${plural(count, "story", "stories")})`;
      const offeredRenames = new Set<string>();
      for (const rename of detectBlockRenames(diffResult, local, remote)) {
        offeredRenames.add(rename.from);
        // The count only informs the prompt, so a failed lookup leaves it out.
        const stories = usage(await storiesUsing(rename.from).catch(() => undefined));
        if (options.dryRun) {
          ui.info(
            `Possible block rename: ${rename.from} → ${rename.to}${stories}. The dry run shows it as a rename. Without --dry-run, schema push asks whether to rename the block in place.`,
          );
          blockRenames.push(rename);
          continue;
        }
        const confirmed = await confirm(
          {
            message: `Rename block ${rename.from} → ${rename.to}${stories}? Otherwise ${rename.to} is created as a new block.`,
            // A wrong rename changes every story using the block, so it takes a yes.
            default: false,
          },
          stderrPromptContext,
        );
        if (confirmed) blockRenames.push(rename);
      }
      if (blockRenames.length > 0) {
        remote = withBlockRenames(remote, blockRenames);
        diffResult = diff();
      }

      // Deleting a block stories still use leaves their content without a
      // schema, so it takes --force.
      if (options.delete && !options.force) {
        const refuse = (message: string) => {
          if (!options.dryRun) {
            throw new CommandError(message);
          }
          ui.warn(message);
        };
        const used: { name: string; label: string }[] = [];
        for (const d of diffResult.diffs) {
          if (d.type !== "component" || d.action !== "stale") continue;
          let count: number;
          try {
            // Not the count the rename prompt showed: a story may have started
            // using the block while the prompt was open.
            count = await countStoriesUsing(space, d.name);
          } catch (maybeError) {
            refuse(
              `Could not check whether stories use ${d.name}, which --delete would delete (${describeError(maybeError)}). Pass --force to delete it without checking.`,
            );
            continue;
          }
          if (count > 0) used.push({ name: d.name, label: `${d.name}${usage(count)}` });
        }
        if (used.length > 0) {
          const one = used.length === 1;
          const stories = `${one ? "the block's" : "the blocks'"} stories`;
          const force = `pass --force to delete ${one ? "it" : "them"} anyway`;
          const advice = used.some(({ name }) => offeredRenames.has(name))
            ? `Confirm the rename, migrate ${stories} first, or ${force}.`
            : `Migrate ${stories} first, or ${force}.`;
          refuse(
            `Stories still use ${one ? "this block" : "these blocks"}, which --delete would delete: ${used.map(({ label }) => label).join(", ")}. ${advice}`,
          );
        }
      }

      // 5. Display diffs
      ui.br();
      ui.log(formatDiffOutput(diffResult, { delete: options.delete }));

      const datasourceWrites = diffResult.diffs.filter(
        (d) => d.type === "datasource" && (d.action === "create" || d.action === "update"),
      );
      // A duplicate is reported on its own: the conflict it also causes would
      // suggest a two-step update, which does not resolve it.
      const dimensionConflicts = datasourceWrites
        .map(
          (d) =>
            describeDuplicateDimensions(d.name, d.after?.dimensions, d.before?.dimensions) ??
            describeDimensionConflicts(d.name, d.after?.dimensions, d.before?.dimensions),
        )
        .filter((message) => message !== null);
      if (dimensionConflicts.length > 0) {
        handleError(new CommandError(dimensionConflicts.join("\n")), verbose);
        return;
      }

      const nothingToPush =
        diffResult.creates === 0 &&
        diffResult.updates === 0 &&
        (!options.delete || diffResult.stale === 0);

      // `migrations run` skips the ops of a migration that a later schema
      // change no longer matches, so one written for an earlier change goes
      // before the push, and one written for this change after it.
      if (!nothingToPush && pendingMigrations.length > 0) {
        const pendingList = pendingMigrations.join(", ");
        ui.warn(
          pendingMigrations.length === 1
            ? `1 content migration is pending on this machine: ${pendingList}. If it was written for an earlier schema change, run it with \`${runMigrations}\` before you push: once the push changes the fields it migrates, migrations run skips its ops. If it was written for the change you're pushing, run it after the push.`
            : `${pendingMigrations.length} content migrations are pending on this machine: ${pendingList}. Run the ones written for an earlier schema change with \`${runMigrations}\` before you push: once the push changes the fields they migrate, migrations run skips their ops. Run the ones written for the change you're pushing after the push.`,
        );
      }

      // 6. Analyze breaking changes and offer migration generation
      if (options.migrations) {
        const breakingChanges = analyzeBreakingChanges(diffResult, local, remote);

        if (breakingChanges.length > 0) {
          const totalChanges = breakingChanges.reduce((sum, c) => sum + c.changes.length, 0);
          ui.br();
          ui.warn(
            `${totalChanges} breaking change(s) detected in ${breakingChanges.length} component(s).`,
          );
          if (!typed && !options.migrationSnapshot) {
            ui.warn("--no-migration-snapshot has no effect without --migration-format typed.");
          }

          // Dry-run: show analysis only, no prompts, no file writes
          if (options.dryRun) {
            ui.info(
              "Without --dry-run, schema push offers to generate a migration for these changes.",
            );
            for (const comp of breakingChanges) {
              for (const change of comp.changes) {
                if (change.kind === "rename") {
                  ui.log(
                    `  Detected rename in '${comp.componentName}': ${change.oldField} → ${change.field}`,
                  );
                }
              }
            }
          } else {
            // Determine if --migrations was explicitly passed (auto-generate) or is just the default (prompt)
            const explicitMigrations = command.getOptionValueSource("migrations") === "cli";
            const shouldGenerate =
              explicitMigrations ||
              (await confirm(
                {
                  message: "Generate migration files for breaking changes?",
                  default: true,
                },
                stderrPromptContext,
              ));

            if (shouldGenerate) {
              // Show detected renames for confirmation, or log them in explicit mode
              for (const comp of breakingChanges) {
                const renames = comp.changes.filter((c) => c.kind === "rename");
                if (renames.length > 0 && explicitMigrations) {
                  for (const r of renames) {
                    if (r.kind === "rename") {
                      ui.log(
                        `  Assumed rename in '${comp.componentName}': ${r.oldField} → ${r.field}`,
                      );
                    }
                  }
                }
                if (renames.length > 0 && !explicitMigrations) {
                  ui.br();
                  ui.log(`Detected renames in '${comp.componentName}':`);
                  for (const r of renames) {
                    if (r.kind === "rename") {
                      ui.log(`  ${r.oldField} → ${r.field}`);
                    }
                  }
                  const renameConfirmed = await confirm(
                    {
                      message: "Are these renames correct?",
                      default: true,
                    },
                    stderrPromptContext,
                  );
                  if (!renameConfirmed) {
                    const declined = new Set(renames.map((r) => r.field));
                    // Convert renames to separate removals
                    comp.changes = comp.changes.flatMap((c) => {
                      if (c.kind === "rename") {
                        return {
                          kind: "removed" as const,
                          field: c.oldField,
                          renameHint: { newFields: [c.field] },
                        };
                      }
                      // Without the rename, the new field holds no values to map.
                      if (c.kind === "options_removed" && declined.has(c.field)) return [];
                      return c;
                    });
                  }
                }
              }

              const files = await writeMigrations(breakingChanges);
              for (const file of files) {
                ui.log(`  Generated: ${displayPath(file, basePath)}`);
              }
              if (files.length > 0) {
                generatedMigrations = { files, changes: breakingChanges };
                if (!typed) {
                  warnJsMigrationsDeprecated("--migration-format typed");
                }
              }
            }
          }
        }
      }

      // Warn about deleted components
      if (options.delete) {
        const deletedComponents = diffResult.diffs.filter(
          (d) => d.type === "component" && d.action === "stale",
        );
        for (const comp of deletedComponents) {
          ui.warn(
            `Component '${comp.name}' will be deleted. Stories using it will have out-of-schema content.`,
          );
        }
        // Only a content type can be a folder's content type.
        await warnAboutFoldersNaming(
          deletedComponents
            .filter((comp) => remote.components.get(comp.name)?.is_root)
            .map((comp) => comp.name),
        );

        // Warn per stale folder that still holds remote components (they will be
        // ungrouped, not deleted, when the group is removed).
        const staleFolders = diffResult.diffs.filter(
          (d) => d.type === "folder" && d.action === "stale",
        );
        if (staleFolders.length > 0) {
          const uuidByPath = new Map<string, string>();
          for (const [uuid, segments] of buildGroupPathByUuid([
            ...remote.componentFolders.values(),
          ])) {
            uuidByPath.set(segments.join("/"), uuid);
          }
          // Only components that survive the push are truly ungrouped. A stale
          // component inside the folder is being deleted, not ungrouped, so it
          // must not inflate the count.
          const staleComponentNames = new Set(
            diffResult.diffs
              .filter((d) => d.type === "component" && d.action === "stale")
              .map((d) => d.name),
          );
          for (const folder of staleFolders) {
            const uuid = uuidByPath.get(folder.name);
            if (!uuid) {
              continue;
            }
            const count = [...remote.components.values()].filter(
              (c) => c.component_group_uuid === uuid && !staleComponentNames.has(c.name),
            ).length;
            if (count > 0) {
              ui.warn(
                `Folder '${folder.name}' will be deleted; ${count} component(s) inside will be ungrouped.`,
              );
            }
          }
        }
      }

      for (const datasource of datasourceWrites) {
        for (const dimension of removedDimensionNames(datasource)) {
          ui.warn(
            `Dimension '${dimension}' of datasource '${datasource.name}' will be deleted along with the values entered for it.`,
          );
        }
      }

      if (diffResult.stale > 0 && !options.delete) {
        ui.warn(
          `${diffResult.stale} stale entity(s) exist remotely but not in schema. Use --delete to remove.`,
        );
      }

      // 7. Dry run stops here
      if (options.dryRun) {
        ui.info("Dry run — no changes applied.");
        logger.info("Dry run completed", {
          creates: diffResult.creates,
          updates: diffResult.updates,
        });
        return;
      }

      // 8. Save changeset
      const resolvedPath = resolvePath(basePath, "");
      const timestamp = new Date().toISOString();

      const changeset: ChangesetData = {
        timestamp,
        spaceId: Number(space),
        remote: {
          components: rawComponents,
          componentFolders: rawComponentFolders,
          datasources: rawDatasources,
        },
        changes: buildChangesetEntries(diffResult, local, remote, { delete: options.delete }),
        migrations: contentMigrationIds(generatedMigrations?.files ?? []),
      };
      const changesetPath = await saveChangeset(resolvedPath, changeset);
      logger.info("Changeset saved", { path: displayPath(changesetPath, basePath) });

      // 9. Execute push (skipped when nothing to push).
      let pushResult: Awaited<ReturnType<typeof executePush>> | null = null;
      if (!nothingToPush) {
        const pushSpinner = ui.createSpinner("Pushing schema...");
        const stalledRenames = new Set<string>();
        const pushedComponents = new Set<string>();
        try {
          pushResult = await executePush(space, local, remote, diffResult, {
            delete: options.delete,
            renames: blockRenames,
            onComponentPushed: (name) => pushedComponents.add(name),
            onRenameWaiting: ({ from, to }, stories) =>
              ui.info(
                `Waiting for the space to rename ${from} → ${to} in ${plural(stories, "story", "stories")}...`,
              ),
            onRenameStalled: (rename, stories) => {
              stalledRenames.add(rename.from);
              const repair = repairRename(rename);
              ui.warn(
                `${plural(stories, "story", "stories")} still ${stories === 1 ? "uses" : "use"} ${rename.from}: the space stopped renaming the block to ${rename.to} in them. Rename it there with ${repair.migration}, then run it with ${repair.run}.`,
              );
            },
            renameRepair: repairRename,
          });
        } catch (error) {
          pushSpinner.failed("Failed to push schema");
          let keptMigrations: string[] = [];
          if (generatedMigrations) {
            // Blocks are updated independently, so some may have landed. A rerun
            // no longer sees their changes, so handle them now.
            const pushed = await pushedBlocks(
              space,
              local,
              generatedMigrations.changes.map((comp) => comp.componentName),
              pushedComponents,
            );
            try {
              keptMigrations = await keepMigrationsForPushedBlocks(generatedMigrations, pushed);
            } catch (keepError) {
              const onDisk: string[] = [];
              for (const file of generatedMigrations.files) {
                if (await fileExists(file)) onDisk.push(file);
              }
              ui.warn(
                `The push failed, and keeping the migration for the blocks it updated failed too (${toError(keepError).message}). These migration files are still on disk:\n${onDisk.map((file) => `  - ${displayPath(file, basePath)}`).join("\n")}\nKeep the ops for the blocks the push already updated, delete the rest, then run schema push again.`,
              );
            }
          }
          // `migrations generate --snapshot before-push` reads the changeset, so it
          // must not take a block the push failed to change for changed.
          await saveChangeset(resolvedPath, {
            ...changeset,
            changes: changeset.changes.map((change) =>
              change.type === "component" && !pushedComponents.has(change.name)
                ? { ...change, failed: true }
                : change,
            ),
            migrations: contentMigrationIds(keptMigrations),
          }).catch((maybeError: unknown) => {
            logger.warn("Failed to mark failed changes in the changeset", {
              path: displayPath(changesetPath, basePath),
              error: toError(maybeError).message,
            });
          });
          throw error;
        }

        summary.total = pushResult.created + pushResult.updated + pushResult.deleted;
        summary.succeeded = summary.total;

        pushSpinner.succeed(
          `Pushed ${pushResult.created} creations, ${pushResult.updated} updates${pushResult.deleted > 0 ? `, ${pushResult.deleted} deletions` : ""}.`,
        );

        const renamedEverywhere = blockRenames.filter(({ from }) => !stalledRenames.has(from));
        const renamedPartly = blockRenames.filter(({ from }) => stalledRenames.has(from));
        if (renamedEverywhere.length > 0) {
          ui.info(
            `Renamed ${renamedEverywhere.map(describeRename).join(", ")} in the space, along with the stories and folders that use ${renamedEverywhere.length === 1 ? "it" : "them"}.`,
          );
        }
        if (renamedPartly.length > 0) {
          ui.info(
            `Renamed ${renamedPartly.map(describeRename).join(", ")} in the space, but not yet in every story that uses ${renamedPartly.length === 1 ? "it" : "them"}.`,
          );
        }

        if (generatedMigrations) {
          ui.info(
            `Generated migrations are scaffolds. Review and adjust them before running \`storyblok ${runCommand}\`.`,
          );
          ui.info(`Run migrations when ready: ${runMigrations}`);
        }

        // Block tags are a dependency of the blocks that name them rather than a
        // diffed entity, so a created tag never appears in the diff output above.
        // Report it here so the space gaining a tag is not silent.
        if (pushResult.createdTags > 0) {
          ui.info(
            `Created ${pushResult.createdTags} block tag(s) the target space did not have yet.`,
          );
        }
      }

      // 10. Write local component files (keeps disk in sync with intended schema state,
      // even when nothing was pushed — so a fresh checkout on an already-in-sync space
      // can still run `stories push` without an extra `components pull` step).
      if (options.writeComponents) {
        try {
          await writeLocalComponents({
            space,
            basePath,
            resolved: local,
            diffResult,
            deleteRemoved: options.delete,
            renamedBlocks: blockRenames.map(({ from }) => from),
            ui,
            logger,
          });
        } catch (writeError) {
          ui.warn(`Failed to write local component files: ${toError(writeError).message}`);
          logger.warn("Failed to write local component files", {
            error: toError(writeError).message,
          });
        }
      }

      // 11. Confirm the outcome last, so a run that only surfaced advisory
      // warnings does not read as a failure.
      ui.br();
      if (pushResult) {
        ui.ok(
          `Schema pushed to space ${space}. ${pushResult.created} created, ${pushResult.updated} updated${pushResult.deleted > 0 ? `, ${pushResult.deleted} deleted` : ""}.`,
          true,
        );
      } else {
        ui.ok(`Schema already up to date with space ${space}, nothing to push.`, true);
      }
      ui.br();
    } catch (maybeError) {
      summary.failed += 1;
      handleError(toError(maybeError), verbose);
    } finally {
      logger.info("Schema push finished", { summary });
      reporter.addSummary("schemaPushResults", summary);
      reporter.finalize();
    }
  });
