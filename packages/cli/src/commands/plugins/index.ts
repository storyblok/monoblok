import { Option } from "commander";
import type { Command } from "commander";
import type { FieldType } from "@storyblok/management-api-client";
import { commands } from "../../constants";
import { addCrudVerbs, createCrudCommand } from "../../lib/crud";
import {
  action,
  addDryRunOption,
  addSpaceOption,
  addTargetArgument,
  addVerbCommand,
  announceDryRun,
  CANCELED,
  isGone,
  noticeIgnoredStdin,
  optionsOf,
  readItems,
  requireSpace,
  STDIN_ARGUMENT,
  STDIN_HELP,
} from "../../lib/crud/commands";
import type { CommonOptions } from "../../lib/crud/commands";
import { assertCanConfirm, confirmWrite } from "../../lib/crud/confirm";
import { CrudError, usageError } from "../../lib/crud/errors";
import { announce, createResultWriter, runBatch } from "../../lib/crud/run";
import type { BatchContext, BatchItem } from "../../lib/crud/run";
import { targetId } from "../../lib/crud/target";
import type { InputRecord, PendingStep, ResultLine } from "../../lib/pipe";
import { getReporter } from "../../lib/reporter/reporter";
import { getStdoutTarget, getUI, page, renderFields, sanitize } from "../../lib/ui";
import type { TableColumn } from "../../lib/ui";
import { getProgram } from "../../program";
import {
  acceptTerms,
  assignFieldPlugin,
  findFieldPlugin,
  findInstallablePlugin,
  installSpacePlugin,
  listAcceptedTermIds,
  listInstallablePlugins,
  listOwnedFieldPlugins,
  listSpacePlugins,
  getSpacePlugin,
  unassignFieldPlugin,
  uninstallSpacePlugin,
} from "./actions";
import type { InstallablePlugin, PluginRef, PluginTerms } from "./actions";
import {
  isPluginType,
  NOUN,
  PLUGIN_TYPES,
  PLUGINS_DOCS_URL,
  PLUGINS_EXAMPLES,
  PLUGINS_HELP,
  pluginName,
  spacePluginsResource,
  toFieldPluginLine,
  toSpacePluginLine,
  toSpacePluginRecord,
  uninstallEffects,
} from "./resource";
import type { PluginLine, PluginType, SpacePluginLine } from "./resource";

type TypeOptions = { type?: string };

type ListOptions = CommonOptions & TypeOptions & { available?: boolean };

type InstallOptions = CommonOptions &
  TypeOptions & { ifNotExists?: boolean; acceptTerms?: boolean; dryRun?: boolean };

type UninstallOptions = CommonOptions &
  TypeOptions & { ifExists?: boolean; yes?: boolean; dryRun?: boolean };

const NO_SECRETS = { secretFields: [] };

const DEFAULT_TYPE: PluginType = "space";

const LIST_COLUMNS: TableColumn<PluginLine>[] = [
  { header: "Type", value: (line) => line.type },
  { header: "ID", value: (line) => String(line.id) },
  { header: "Slug", value: pluginName },
  { header: "Name", value: (line) => line.name, flexible: true },
  {
    header: "Details",
    value: (line) =>
      line.type === "field" ? `owner: ${line.owner}` : line.lab === true ? "lab" : "",
  },
];

/** `--type` from a config file isn't checked by commander's choices. */
function readType(options: TypeOptions): PluginType | undefined {
  if (options.type === undefined) {
    return undefined;
  }
  if (!isPluginType(options.type)) {
    throw usageError(`--type takes ${PLUGIN_TYPES.join(" or ")}.`);
  }
  return options.type;
}

function addTypeOption(command: Command, description: string): Command {
  return command.addOption(new Option("--type <type>", description).choices(PLUGIN_TYPES));
}

/** An all-digit target is an ID first, then a slug or name. */
function refFromTarget(target: string): PluginRef {
  return { id: targetId(target), name: target };
}

/** A piped plugin: its `type`, and its `id`, or else its slug (space) or name (field). */
function readLine(line: InputRecord, fallback: PluginType): { type: PluginType; ref: PluginRef } {
  const type = line.type ?? fallback;
  if (!isPluginType(type)) {
    throw new CrudError(`"type" takes ${PLUGIN_TYPES.join(" or ")}.`);
  }
  if (line.id !== undefined && line.id !== null) {
    if (typeof line.id !== "number") {
      throw new CrudError('"id" takes a number.');
    }
    return { type, ref: { id: line.id } };
  }
  const nameField = type === "space" ? "slug" : "name";
  const name = line[nameField];
  if (typeof name !== "string") {
    throw new CrudError(`The record has neither an ID nor a ${nameField}.`);
  }
  return { type, ref: { name } };
}

function findInstalled<T extends SpacePluginLine>(installed: T[], { id, name }: PluginRef) {
  return (
    installed.find((plugin) => id !== undefined && plugin.id === id) ??
    installed.find((plugin) => name !== undefined && plugin.slug === name)
  );
}

function toInstallableLine(plugin: InstallablePlugin): SpacePluginLine {
  const { id, slug, name, plan_level, lab } = plugin;
  return { type: "space", id, slug, name, plan_level, ...(lab && { lab }) };
}

function describeTerms(terms: PluginTerms[]): string {
  return sanitize(
    terms.map(({ name, url }) => [name, url && `(${url})`].join(" ").trim()).join(", "),
  );
}

/**
 * What is left to do in Storyblok after the install, on a terminal as a notice
 * too. Whether a hosted plugin was granted access is unknown, so only a fresh
 * install asks for it.
 */
function pendingSteps(
  plugin: InstallablePlugin,
  missingTerms: PluginTerms[],
  freshInstall: boolean,
): PendingStep[] {
  const steps: PendingStep[] = [];
  if (missingTerms.length > 0) {
    steps.push("accept_terms");
    announce(
      `"${sanitize(plugin.slug)}" works once the space accepts its terms: ${describeTerms(missingTerms)}. Pass --accept-terms, or accept them in Storyblok.`,
    );
  }
  if (freshInstall && plugin.embedded_app_url) {
    steps.push("grant_access");
    announce(
      `"${sanitize(plugin.slug)}" asks for access to the space: open it in Storyblok to grant it.`,
    );
  }
  return steps;
}

async function printRecord(record: Record<string, unknown>): Promise<void> {
  if (getStdoutTarget() === "terminal") {
    await page(`${renderFields(record)}\n`);
  } else {
    getUI().writeMachineOutput(JSON.stringify(record));
  }
}

/** The ID a skip line may carry: a piped record's, or a command-line target's when all digits. */
function skipped(type: PluginType, ref: PluginRef, reason: "exists" | "not_found"): ResultLine {
  return { id: ref.id ?? null, name: null, type, action: "skip", _skipped: true, _reason: reason };
}

const notAssigned = (hint = "") =>
  new CrudError(`No field plugin assigned to the space matches the given ID or name.${hint}`);

const notInstalled = (hint = "") =>
  new CrudError(`No plugin installed in the space matches the given ID or slug.${hint}`);

export const pluginsCommand = createCrudCommand(getProgram(), {
  name: commands.PLUGINS,
  description: "Manage the plugins of your space",
  help: { docsUrl: PLUGINS_DOCS_URL, examples: PLUGINS_EXAMPLES },
});

function addListVerb(parent: Command): void {
  const command = addSpaceOption(
    addTypeOption(
      addVerbCommand(parent, "list", { help: PLUGINS_HELP })
        .description("List the space's plugins")
        .option(
          "--available",
          "list the plugins the space can install instead: public and lab space plugins, and field plugins you can assign",
        ),
      "list only plugins of this type",
    ),
  );
  command.action(
    action(NO_SECRETS, async (_scrubber, _options: ListOptions, cmd: Command) => {
      const options = optionsOf<ListOptions>(cmd);
      const type = readType(options);
      const spaceId = requireSpace(options);
      const available = Boolean(options.available);
      const lines: PluginLine[] = [];
      // Read first even for field plugins: it fails for a space the caller can't see.
      const installed = await listSpacePlugins(spaceId);
      if (type !== "field") {
        if (available) {
          const installedIds = new Set(installed.map((plugin) => plugin.app_id));
          const installable = await listInstallablePlugins(spaceId);
          lines.push(
            ...installable.filter((plugin) => !installedIds.has(plugin.id)).map(toInstallableLine),
          );
        } else {
          lines.push(...installed.map(toSpacePluginLine));
        }
      }
      if (type !== "space") {
        const { fieldTypes: owned, orgAdminRequired } = await listOwnedFieldPlugins();
        if (orgAdminRequired) {
          announce(
            "Your organization's field plugins aren't listed: listing them takes the organization's admin role.",
          );
        }
        lines.push(
          ...owned
            .filter((fieldType) => fieldType.space_ids.includes(spaceId) !== available)
            .map(toFieldPluginLine),
        );
      }
      if (lines.length === 0 && getStdoutTarget() === "terminal") {
        announce(available ? "No plugins to install." : "No plugins in this space.");
        getReporter().finalize();
        return;
      }
      const writer = createResultWriter(LIST_COLUMNS);
      for (const line of lines) {
        await writer.write(line);
      }
      await writer.end();
      getReporter().finalize();
    }),
  );
}

function addGetVerb(parent: Command): void {
  const command = addSpaceOption(
    addTypeOption(
      addVerbCommand(parent, "get", { help: PLUGINS_HELP })
        .description("Print one plugin of the space")
        .argument("<plugin>", "plugin ID, or a space plugin's slug or a field plugin's name"),
      `the plugin's type (default: ${DEFAULT_TYPE})`,
    ),
  );
  command.action(
    action(NO_SECRETS, async (_scrubber, target: string, _options: TypeOptions, cmd: Command) => {
      const options = optionsOf<CommonOptions & TypeOptions>(cmd);
      const type = readType(options) ?? DEFAULT_TYPE;
      const spaceId = requireSpace(options);
      const ref = refFromTarget(target);
      if (type === "space") {
        const plugin = findInstalled((await listSpacePlugins(spaceId)).map(toSpacePluginLine), ref);
        if (!plugin) {
          throw notInstalled();
        }
        const { app_provision } = await getSpacePlugin(spaceId, plugin.id);
        await printRecord(toSpacePluginRecord(app_provision));
      } else {
        const fieldType = await findFieldPlugin(ref);
        if (!fieldType?.space_ids.includes(spaceId)) {
          throw notAssigned();
        }
        await printRecord({
          ...toFieldPluginLine(fieldType),
          space_ids: fieldType.space_ids,
          options: fieldType.options,
        });
      }
      getReporter().finalize();
    }),
  );
}

function addInstallVerb(parent: Command): void {
  const command = addSpaceOption(
    addDryRunOption(
      addTypeOption(
        addTargetArgument(
          addVerbCommand(parent, "install", { help: PLUGINS_HELP }).description(
            "Install a plugin in the space, or many from stdin with -",
          ),
          "plugin",
          `plugin ID, a space plugin's slug or a field plugin's name, or - to read ${STDIN_HELP} from stdin`,
        ),
        `the plugin's type (default: ${DEFAULT_TYPE}); piped records may set their own`,
      )
        .option("--if-not-exists", "skip a plugin the space has, so reruns pass")
        .option("--accept-terms", "accept the plugin's terms for the space, if it has any"),
      "print what would be installed, without installing",
    ),
  );
  command.action(
    action(
      NO_SECRETS,
      async (scrubber, target: string | undefined, _options: InstallOptions, cmd: Command) => {
        const options = optionsOf<InstallOptions>(cmd);
        if (target === undefined) {
          throw usageError("Pass the plugin to install, or `-` to read plugins from stdin.");
        }
        const defaultType = readType(options) ?? DEFAULT_TYPE;
        const spaceId = requireSpace(options);
        const readsStdin = target === STDIN_ARGUMENT;
        if (!readsStdin) {
          noticeIgnoredStdin();
        }
        const items: BatchItem<InputRecord | undefined>[] = readsStdin
          ? await readItems(scrubber)
          : [{ value: undefined }];
        announceDryRun(options.dryRun);
        const dryRun = Boolean(options.dryRun);
        const ifNotExists = Boolean(options.ifNotExists);
        const withTerms = Boolean(options.acceptTerms);

        // A wrong space fails here once, not once per plugin.
        const installedIds = new Set((await listSpacePlugins(spaceId)).map(({ app_id }) => app_id));
        let acceptedTermIds: Set<number> | undefined;

        /** Accepts the plugin's terms the space lacks with --accept-terms; returns those still missing. */
        const settleTerms = async (plugin: InstallablePlugin): Promise<PluginTerms[]> => {
          if (plugin.terms.length === 0) {
            return [];
          }
          acceptedTermIds ??= new Set(await listAcceptedTermIds(spaceId));
          const accepted = acceptedTermIds;
          const missing = plugin.terms.filter(({ id }) => id === undefined || !accepted.has(id));
          if (!withTerms || missing.length === 0) {
            return missing;
          }
          if (!dryRun) {
            await acceptTerms(
              spaceId,
              missing.flatMap(({ key }) => (key ? [key] : [])),
            );
          }
          for (const { id } of missing) {
            if (id !== undefined) {
              accepted.add(id);
            }
          }
          if (dryRun) {
            announce(
              `Would accept the terms of "${sanitize(plugin.slug)}" for the space: ${describeTerms(missing)}.`,
            );
            return [];
          }
          announce(
            `Accepted the terms of "${sanitize(plugin.slug)}" for the space: ${describeTerms(missing)}.`,
          );
          return [];
        };

        const installSpace = async (ref: PluginRef, batch: BatchContext): Promise<ResultLine> => {
          const plugin = await findInstallablePlugin(spaceId, ref);
          if (!plugin) {
            throw new CrudError(
              "No plugin matches the given ID or slug. Run `storyblok plugins list --available` for the public and lab plugins the space can install, and pass --type field for a field plugin.",
            );
          }
          batch.id = plugin.id;
          batch.name = plugin.slug;
          const installed = installedIds.has(plugin.id);
          if (installed && !ifNotExists) {
            throw new CrudError(
              "The plugin is already installed in the space. Pass --if-not-exists to skip installed plugins.",
            );
          }
          // Terms first, so a failed acceptance installs nothing.
          const missingTerms = await settleTerms(plugin);
          if (!installed && !dryRun) {
            await installSpacePlugin(spaceId, plugin.id);
          }
          installedIds.add(plugin.id);
          const pending = pendingSteps(plugin, missingTerms, !installed);
          return {
            id: plugin.id,
            name: plugin.slug,
            type: "space",
            ...(installed
              ? { action: "skip", _skipped: true, _reason: "exists" }
              : { action: "install" }),
            ...(pending.length > 0 && { _pending: pending }),
          };
        };

        const assignField = async (ref: PluginRef, batch: BatchContext): Promise<ResultLine> => {
          const fieldType = await findFieldPlugin(ref);
          if (!fieldType) {
            throw new CrudError("No field plugin matches the given ID or name.");
          }
          batch.id = fieldType.id;
          batch.name = fieldType.name;
          if (fieldType.space_ids.includes(spaceId)) {
            if (!ifNotExists) {
              throw new CrudError(
                "The field plugin is already assigned to the space. Pass --if-not-exists to skip assigned plugins.",
              );
            }
            return {
              id: fieldType.id,
              name: fieldType.name,
              type: "field",
              action: "skip",
              _skipped: true,
              _reason: "exists",
            };
          }
          if (!dryRun) {
            await assignFieldPlugin(fieldType, spaceId);
          }
          return { id: fieldType.id, name: fieldType.name, type: "field", action: "install" };
        };

        await runBatch({
          verb: "install",
          noun: NOUN,
          items,
          dryRun,
          scrubber,
          verbose: Boolean(options.verbose),
          handle: async ({ value: line }, batch) => {
            const { type, ref } = line
              ? readLine(line, defaultType)
              : { type: defaultType, ref: refFromTarget(target) };
            return type === "space" ? installSpace(ref, batch) : assignField(ref, batch);
          },
        });
      },
    ),
  );
}

type Uninstallable =
  | { type: "space"; plugin: SpacePluginLine }
  | { type: "field"; plugin: PluginLine; fieldType: FieldType };

function addUninstallVerb(parent: Command): void {
  const command = addSpaceOption(
    addDryRunOption(
      addTypeOption(
        addTargetArgument(
          addVerbCommand(parent, "uninstall", { help: PLUGINS_HELP }).description(
            "Uninstall a plugin from the space, or many from stdin with -",
          ),
          "plugin",
          `plugin ID, a space plugin's slug or a field plugin's name, or - to read ${STDIN_HELP} from stdin`,
        ),
        `the plugin's type (default: ${DEFAULT_TYPE}); piped records may set their own`,
      )
        .option("--yes", "skip the confirmation prompt; required with -")
        .option("--if-exists", "skip a plugin the space doesn't have, so reruns pass"),
      "print what would be uninstalled, without uninstalling",
    ),
  );
  command.action(
    action(
      NO_SECRETS,
      async (scrubber, target: string | undefined, _options: UninstallOptions, cmd: Command) => {
        const options = optionsOf<UninstallOptions>(cmd);
        if (target === undefined) {
          throw usageError("Pass the plugin to uninstall, or `-` to read plugins from stdin.");
        }
        const defaultType = readType(options) ?? DEFAULT_TYPE;
        const readsStdin = target === STDIN_ARGUMENT;
        const confirmOptions = {
          yes: Boolean(options.yes),
          dryRun: Boolean(options.dryRun),
          readsStdin,
        };
        // Before any request: the run cannot go ahead whatever the space holds.
        assertCanConfirm(confirmOptions);
        const spaceId = requireSpace(options);
        if (!readsStdin) {
          noticeIgnoredStdin();
        }
        const items: BatchItem<InputRecord | undefined>[] = readsStdin
          ? await readItems(scrubber)
          : [{ value: undefined }];
        const installed = (await listSpacePlugins(spaceId)).map(toSpacePluginLine);

        const find = async (
          type: PluginType,
          ref: PluginRef,
        ): Promise<Uninstallable | undefined> => {
          if (type === "space") {
            const plugin = findInstalled(installed, ref);
            return plugin && { type, plugin };
          }
          const fieldType = await findFieldPlugin(ref);
          return fieldType?.space_ids.includes(spaceId)
            ? { type, plugin: toFieldPluginLine(fieldType), fieldType }
            : undefined;
        };

        const targetRef = refFromTarget(target);
        let found: Uninstallable | undefined;
        if (!readsStdin) {
          found = await find(defaultType, targetRef);
          if (found) {
            const { plugin } = found;
            const label = sanitize(pluginName(plugin));
            const question =
              plugin.type === "space"
                ? `Uninstall plugin "${label}" (ID ${plugin.id})?`
                : `Remove field plugin "${label}" (ID ${plugin.id}) from the space?`;
            const confirmed = await confirmWrite(
              () => `${question} ${uninstallEffects(plugin)}`,
              confirmOptions,
            );
            if (!confirmed) {
              getUI().info(CANCELED);
              return;
            }
          }
        }
        announceDryRun(options.dryRun);

        await runBatch({
          verb: "uninstall",
          noun: NOUN,
          items,
          dryRun: Boolean(options.dryRun),
          scrubber,
          verbose: Boolean(options.verbose),
          handle: async ({ value: line }, batch): Promise<ResultLine> => {
            const { type, ref } = line
              ? readLine(line, defaultType)
              : { type: defaultType, ref: targetRef };
            const match = line ? await find(type, ref) : found;
            if (!match) {
              if (options.ifExists) {
                return skipped(type, ref, "not_found");
              }
              batch.id = ref.id;
              throw type === "space"
                ? notInstalled(" Pass --if-exists to skip plugins the space doesn't have.")
                : notAssigned(" Pass --if-exists to skip field plugins the space doesn't have.");
            }
            const { plugin } = match;
            const name = pluginName(plugin);
            batch.id = plugin.id;
            batch.name = name;
            if (!options.dryRun) {
              try {
                if (match.type === "space") {
                  await uninstallSpacePlugin(spaceId, plugin.id);
                } else {
                  await unassignFieldPlugin(match.fieldType, spaceId);
                }
              } catch (maybeError) {
                if (options.ifExists && isGone(maybeError)) {
                  return skipped(match.type, { id: plugin.id }, "not_found");
                }
                throw maybeError;
              }
            }
            // A later line for the same space plugin finds it gone, in a dry run too.
            if (match.type === "space") {
              installed.splice(installed.indexOf(match.plugin), 1);
            }
            return { id: plugin.id, name, type: match.type, action: "uninstall" };
          },
        });
      },
    ),
  );
}

addListVerb(pluginsCommand);
addGetVerb(pluginsCommand);
addInstallVerb(pluginsCommand);
addCrudVerbs(pluginsCommand, spacePluginsResource, { verbs: ["update"] });
addUninstallVerb(pluginsCommand);
