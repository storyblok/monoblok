import { existsSync } from "node:fs";
import { resolve } from "pathe";

import { CommandError, toError } from "../../../../utils";
import { DEFAULT_STORAGE_DIR } from "../../../../utils/filesystem";
import { isRecord } from "../../../../utils/object";
import { importUserModule } from "../../../../utils/user-module";
import { SCHEMA_ENTRY_RELATIVE_PATH } from "../constants";

/**
 * Where the generated `FieldPlugins` type comes from.
 *
 * - `schema`, the module exports a `defineSchema` result named `schema` (what
 *   `schema init` writes).
 * - `record`, the module exports a bare `fieldPlugins` record.
 * - `none`: nothing to import; `FieldPlugins` becomes `Record<never, never>`.
 *
 * `none` carries the path that was searched, so a message telling the user where
 * to put a module names the path this run actually looked at. `--path` moves it,
 * and naming the default there would point at a file the user may already have.
 *
 * It also carries *why* nothing resolved, because the two cases need opposite
 * advice: `missing` means write a module at that path, `unusable` means the
 * module is already there and its export needs renaming. `schema init` writes a
 * `schema` export with no `fieldPlugins` key, so `unusable` is the case a user
 * following the docs hits first, and telling them to create a file they are
 * looking at reads as the command failing to see it.
 *
 * `unloadable` means the convention-path module exists but threw on import (a
 * missing `@storyblok/schema`, a half-edited file). `unused` means it was never
 * loaded, because the space has no `custom` fields to type.
 */
export type FieldPluginsSource =
  | {
      kind: "none";
      reason: "missing" | "unusable" | "unloadable" | "unused";
      searchedPath: string;
      nearMissExport?: string;
      /** Why the convention-path module failed to load, for `unloadable`. */
      loadError?: string;
    }
  | { kind: "schema"; modulePath: string; fieldTypes: string[] }
  | { kind: "record"; modulePath: string; fieldTypes: string[] };

/** Collects the `fieldType` of every entry in a `fieldPlugins` record. */
function collectFieldTypes(fieldPlugins: Record<string, unknown>): string[] {
  const fieldTypes: string[] = [];
  for (const plugin of Object.values(fieldPlugins)) {
    if (
      isRecord(plugin) &&
      typeof plugin.fieldType === "string" &&
      !fieldTypes.includes(plugin.fieldType)
    ) {
      fieldTypes.push(plugin.fieldType);
    }
  }
  return fieldTypes;
}

/**
 * Names an export that looks like it was meant to be picked up but is not named
 * `schema` or `fieldPlugins`, so the error can point at the near miss instead of
 * only restating the contract. Returns the first such export name.
 *
 * Both accepted shapes are recognised, a `defineSchema` result carrying
 * `fieldPlugins` and a bare record of `defineFieldPlugin` results. Only the
 * error message is affected: the emitted file imports the export by name, so
 * accepting an arbitrary name would mean threading it through rendering too.
 */
function findNearMissExport(module: Record<string, unknown>): string | undefined {
  for (const [name, value] of Object.entries(module)) {
    if (name === "schema" || name === "fieldPlugins" || name === "default") {
      continue;
    }
    if (!isRecord(value)) {
      continue;
    }
    if (isRecord(value.fieldPlugins)) {
      return name;
    }
    const entries = Object.values(value);
    if (
      entries.length > 0 &&
      entries.every((entry) => isRecord(entry) && typeof entry.fieldType === "string")
    ) {
      return name;
    }
  }
  return undefined;
}

/** Where the field-plugins module is, and whether the user named it. */
export interface FieldPluginsLocation {
  modulePath: string;
  /** `true` for `--field-plugins`, `false` for the convention path. */
  isExplicit: boolean;
}

/**
 * Locates the field-plugins module without loading it.
 *
 * Runs before anything is fetched from the space, so a typo in an explicit
 * `--field-plugins` fails before the Management API calls rather than after
 * them. The convention path honours `--path`, the same base the generated types
 * are written under.
 */
export function locateFieldPluginsModule(options: {
  cwd: string;
  path?: string;
  override?: string;
}): FieldPluginsLocation {
  if (options.override === undefined) {
    return {
      modulePath: resolve(
        options.cwd,
        options.path ?? DEFAULT_STORAGE_DIR,
        SCHEMA_ENTRY_RELATIVE_PATH,
      ),
      isExplicit: false,
    };
  }

  const modulePath = resolve(options.cwd, options.override);
  if (!existsSync(modulePath)) {
    throw new CommandError(`Field plugins module not found: ${modulePath}`);
  }
  return { modulePath, isExplicit: true };
}

/**
 * Loads the module whose `defineFieldPlugin` declarations type `custom`
 * fields. The generated file imports the module by path and lets TypeScript do
 * the real work; this only needs to know which export shape it has and which
 * `fieldType`s it registers.
 *
 * Detecting that means *executing* the module, since the shape is a runtime
 * value. So any top-level side effects in the user's schema file run. Callers
 * skip the convention path when the space has no `custom` fields, so a project
 * that only ran `schema init` does not execute its schema on every run.
 *
 * An explicit `--field-plugins` module that fails to load or is unusable is an
 * error. The convention path degrades to `none` instead, because the user never
 * pointed at it: a missing file, a file that throws on import, and a file with
 * the wrong exports all leave `custom` fields untyped. That degradation is not
 * silent: each unmapped `field_type` is reported afterwards, with the reason.
 */
export async function loadFieldPluginsSource({
  modulePath,
  isExplicit,
}: FieldPluginsLocation): Promise<FieldPluginsSource> {
  if (!existsSync(modulePath)) {
    if (isExplicit) {
      throw new CommandError(`Field plugins module not found: ${modulePath}`);
    }
    return { kind: "none", reason: "missing", searchedPath: modulePath };
  }

  let module: Record<string, unknown>;
  try {
    module = await importUserModule(modulePath, "Field plugins module");
  } catch (maybeError) {
    const message = toError(maybeError).message;
    if (isExplicit) {
      throw new CommandError(`Failed to load field plugins from ${modulePath}: ${message}`);
    }
    return { kind: "none", reason: "unloadable", searchedPath: modulePath, loadError: message };
  }

  const schemaExport = module.schema;
  if (isRecord(schemaExport) && isRecord(schemaExport.fieldPlugins)) {
    return { kind: "schema", modulePath, fieldTypes: collectFieldTypes(schemaExport.fieldPlugins) };
  }

  if (isRecord(module.fieldPlugins)) {
    return { kind: "record", modulePath, fieldTypes: collectFieldTypes(module.fieldPlugins) };
  }

  const nearMiss = findNearMissExport(module);
  if (isExplicit) {
    throw new CommandError(
      `${modulePath} exports neither a \`schema\` (a defineSchema result with fieldPlugins) nor a \`fieldPlugins\` record.${
        nearMiss === undefined
          ? ""
          : ` Found \`${nearMiss}\`, which looks like one: rename it to \`schema\` or \`fieldPlugins\`.`
      }`,
    );
  }
  // The convention path degrades rather than failing, but the near miss is still
  // worth carrying: the unmapped-field-type warning can then name the export to
  // rename instead of restating the contract.
  return {
    kind: "none",
    reason: "unusable",
    searchedPath: modulePath,
    ...(nearMiss === undefined ? {} : { nearMissExport: nearMiss }),
  };
}
