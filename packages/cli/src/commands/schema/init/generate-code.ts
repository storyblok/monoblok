import { BLOCK_ICONS, LEGACY_BLOCK_ICONS } from "@storyblok/schema";
import * as officialFieldPlugins from "@storyblok/schema/field-plugins";
import {
  collectRestrictionFolderVars,
  componentVarName,
  formatValue,
  generateFieldCode,
  INDENT,
  omitEmptyArrays,
  quoteString,
  resolveTagRefs,
  resolveVarNames,
  sortSchemaByPos,
  stripKeys,
  toCamelCaseIdentifier,
  toLayoutDslField,
} from "@storyblok/schema/internal/codegen";

import type { Component, ComponentFolder, Datasource } from "../../../types";
import { isFieldPlugin } from "../../../utils/schema/classify-exports";
import { buildGroupPathByUuid } from "../folders";
import {
  COMPONENT_DEFAULTS,
  COMPONENT_STRIP_KEYS,
  DATASOURCE_STRIP_KEYS,
  isRecord,
} from "../utils";

/** `<block>.<field>` paths of layout fields whose `required` `toLayoutDslField` removes. */
export function collectRequiredLayoutFields(components: Component[]): string[] {
  const result: string[] = [];
  for (const component of components) {
    for (const [fieldName, field] of Object.entries(component.schema ?? {})) {
      if (isRecord(field) && toLayoutDslField(field).removedRequired) {
        result.push(`${component.name}.${fieldName}`);
      }
    }
  }
  return result;
}

/**
 * Converts a string to kebab-case, keeping only filesystem/shell-safe
 * characters. Handles snake_case, camelCase, PascalCase, and space-separated
 * words; any remaining non-`[a-z0-9-]` characters collapse to a single `-`.
 */
function toKebabCase(str: string): string {
  return str
    .replace(/[\s_]+/g, "-")
    .replace(/([a-z])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Returns the variable name for a datasource. e.g. `'Categories'` -> `'categoriesDatasource'` */
export function datasourceVarName(name: string): string {
  return `${toCamelCaseIdentifier(name)}Datasource`;
}

/** Returns the variable name for a folder. e.g. `'My Layout'` -> `'myLayoutFolder'` */
export function folderVarName(name: string): string {
  return `${toCamelCaseIdentifier(name)}Folder`;
}

/**
 * Resolves an ordered list of already-sanitized base file names to unique ones.
 * `toKebabCase` is lossy (it collapses `_`/`-` runs and strips symbols), so two
 * distinct source names can produce the same file name even though the raw names
 * are unique. Collisions get a `-2`, `-3`, … suffix so generated files never
 * overwrite each other and each `schema.ts` import resolves unambiguously.
 *
 * `dirKeys` scopes uniqueness per directory: blocks live in their group
 * subdirectory, so two blocks with the same file name in *different* group
 * directories don't collide on disk and must keep their shared name. Pass the
 * containing directory (e.g. the joined group path) per index; omit for a flat
 * layout (datasources). Index-aligned to `baseNames`.
 */
export function resolveFileNames(baseNames: string[], dirKeys?: string[]): string[] {
  const usedByDir = new Map<string, Set<string>>();
  return baseNames.map((base, i) => {
    const dir = dirKeys?.[i] ?? "";
    let used = usedByDir.get(dir);
    if (!used) {
      used = new Set<string>();
      usedByDir.set(dir, used);
    }
    let candidate = base;
    let n = 2;
    while (used.has(candidate)) {
      candidate = `${base}-${n++}`;
    }
    used.add(candidate);
    return candidate;
  });
}

const FALLBACK_FIELD_PLUGIN_FILE_NAME = "field-plugin";

/** Returns the file name (without extension) for a field plugin. e.g. `'@acme/MyPicker'` -> `'acme-my-picker'` */
export function fieldPluginFileName(fieldType: string): string {
  return toKebabCase(fieldType) || FALLBACK_FIELD_PLUGIN_FILE_NAME;
}

/** Returns the variable name for a field plugin file name. e.g. `'acme-my-picker'` -> `'acmeMyPickerFieldPlugin'` */
export function fieldPluginVarName(fileName: string): string {
  return `${toCamelCaseIdentifier(fileName)}FieldPlugin`;
}

/** Returns the file name (without extension) for a component. e.g. `'teaser_list'` -> `'teaser-list'` */
export function componentFileName(name: string): string {
  return toKebabCase(name);
}

/** Returns the file name (without extension) for a datasource, using slug if available. */
export function datasourceFileName(
  datasource: Pick<Datasource, "name"> & { slug?: string },
): string {
  return toKebabCase(datasource.slug || datasource.name);
}

/**
 * A component paired with the identifiers derived for it: a unique `export`
 * variable name, a unique file name (deduped within its group directory), and
 * the group-path `segments` that place its file. Resolved once so the written
 * file path and the `schema.ts` import path are the same value by construction.
 */
export interface ResolvedComponent {
  component: Component;
  varName: string;
  fileName: string;
  segments: string[];
}

/** A datasource paired with its unique variable name and (flat) file name. */
export interface ResolvedDatasource {
  datasource: Datasource;
  varName: string;
  fileName: string;
}

/**
 * Resolves each component to its unique variable and file names.
 * `segmentsByIndex` gives the group-path directory segments per component
 * (index-aligned to `components`); file-name uniqueness is scoped to that
 * directory, so identically-named blocks in different groups keep their name.
 */
export function resolveComponents(
  components: Component[],
  segmentsByIndex: string[][],
): ResolvedComponent[] {
  const varNames = resolveVarNames(
    components.map((c) => c.name),
    componentVarName,
  );
  const fileNames = resolveFileNames(
    components.map((c) => componentFileName(c.name)),
    segmentsByIndex.map((segments) => segments.join("/")),
  );
  return components.map((component, i) => ({
    component,
    varName: varNames[i],
    fileName: fileNames[i],
    segments: segmentsByIndex[i],
  }));
}

/** Resolves each datasource to its unique variable and file names (flat layout). */
export function resolveDatasources(datasources: Datasource[]): ResolvedDatasource[] {
  const varNames = resolveVarNames(
    datasources.map((d) => d.name),
    datasourceVarName,
  );
  const fileNames = resolveFileNames(datasources.map((d) => datasourceFileName(d)));
  return datasources.map((datasource, i) => ({
    datasource,
    varName: varNames[i],
    fileName: fileNames[i],
  }));
}

/**
 * A custom field plugin referenced by the space's blocks. An `official` plugin
 * ships with `@storyblok/schema/field-plugins` and is imported as `varName`; any
 * other plugin gets a generated placeholder file, because only the plugin knows
 * the shape of the value it stores.
 */
export type ResolvedFieldPlugin =
  | { kind: "official"; fieldType: string; varName: string }
  | PlaceholderFieldPlugin;

export interface PlaceholderFieldPlugin {
  kind: "placeholder";
  fieldType: string;
  varName: string;
  fileName: string;
}

const OFFICIAL_FIELD_PLUGIN_VAR_BY_TYPE = new Map<string, string>(
  Object.entries(officialFieldPlugins).flatMap(([varName, plugin]): [string, string][] =>
    isFieldPlugin(plugin) && typeof plugin.fieldType === "string"
      ? [[plugin.fieldType, varName]]
      : [],
  ),
);

export interface CustomFieldTypes {
  /** Unique field types, in code-unit order so generated names don't depend on the locale. */
  fieldTypes: string[];
  /** `<block>.<field>` paths of custom fields that name no field plugin. */
  fieldsWithoutFieldType: string[];
}

/** Collects the field plugins that the `custom` fields across `components` reference. */
export function collectCustomFieldTypes(components: Component[]): CustomFieldTypes {
  const fieldTypes = new Set<string>();
  const fieldsWithoutFieldType: string[] = [];
  for (const component of components) {
    for (const [fieldName, field] of Object.entries(component.schema ?? {})) {
      if (!isRecord(field) || field.type !== "custom") {
        continue;
      }
      if (typeof field.field_type === "string" && field.field_type !== "") {
        fieldTypes.add(field.field_type);
      } else {
        fieldsWithoutFieldType.push(`${component.name}.${fieldName}`);
      }
    }
  }
  return { fieldTypes: [...fieldTypes].sort(), fieldsWithoutFieldType };
}

/** Resolves each field type to an official plugin import or a uniquely named placeholder. */
export function resolveFieldPlugins(fieldTypes: string[]): ResolvedFieldPlugin[] {
  const placeholderTypes = fieldTypes.filter(
    (fieldType) => !OFFICIAL_FIELD_PLUGIN_VAR_BY_TYPE.has(fieldType),
  );
  const fileNames = resolveFileNames(placeholderTypes.map(fieldPluginFileName));
  const varNames = resolveVarNames(
    fileNames,
    fieldPluginVarName,
    OFFICIAL_FIELD_PLUGIN_VAR_BY_TYPE.values(),
  );
  let placeholderIndex = 0;
  return fieldTypes.map((fieldType) => {
    const officialVarName = OFFICIAL_FIELD_PLUGIN_VAR_BY_TYPE.get(fieldType);
    if (officialVarName) {
      return { kind: "official", fieldType, varName: officialVarName };
    }
    const i = placeholderIndex++;
    return { kind: "placeholder", fieldType, varName: varNames[i], fileName: fileNames[i] };
  });
}

/** Generates a placeholder field plugin file whose validator accepts any value. */
export function generateFieldPluginFile(fieldType: string, varName: string): string {
  return [
    "import { defineFieldPlugin } from '@storyblok/schema';",
    "",
    "// Placeholder: accepts any value. Replace `value` with a Standard Schema validator",
    "// (Zod, Valibot, ArkType, or hand-written) for the value this plugin stores.",
    "// Declare `plugin` if the plugin stores it (legacy plugins do).",
    `export const ${varName} = defineFieldPlugin({`,
    `${INDENT}fieldType: ${quoteString(fieldType)},`,
    `${INDENT}value: {`,
    `${INDENT}${INDENT}'~standard': {`,
    `${INDENT}${INDENT}${INDENT}version: 1,`,
    `${INDENT}${INDENT}${INDENT}vendor: 'storyblok-placeholder',`,
    `${INDENT}${INDENT}${INDENT}validate: (value: unknown) => ({ value }),`,
    `${INDENT}${INDENT}},`,
    `${INDENT}},`,
    "});",
    "",
  ].join("\n");
}

/**
 * A remote component group paired with its unique `folders.ts` variable name
 * and the (slugified) directory-path segments it corresponds to.
 */
export interface ResolvedFolder {
  folder: ComponentFolder;
  varName: string;
  /** Slugified path segments (identity + directory mirror), parent-first. */
  segments: string[];
}

/**
 * Resolves remote component groups to unique `folders.ts` variable names, in
 * parent-first order (parents are declared, and thus referenceable, before
 * their children — required since `defineFolder({ parent })` is a value ref).
 */
export function resolveFolders(folders: ComponentFolder[]): ResolvedFolder[] {
  const pathByUuid = buildGroupPathByUuid(folders);
  const ordered = [...folders].sort(
    (a, b) => (pathByUuid.get(a.uuid)?.length ?? 0) - (pathByUuid.get(b.uuid)?.length ?? 0),
  );
  const varNames = resolveVarNames(
    ordered.map((f) => f.name),
    folderVarName,
  );
  return ordered.map((folder, i) => ({
    folder,
    varName: varNames[i],
    segments: pathByUuid.get(folder.uuid) ?? [],
  }));
}

/**
 * Drops the optional component metadata that is already at its reset value.
 *
 * Push always sends these keys with their reset value, so that removing one from
 * the local schema clears it remotely. That turns an unset field from `null` into
 * `""` in the space, and emitting `""` back would make the second `schema init`
 * differ from the first for a field nobody ever set. Omitting them keeps `init`
 * idempotent and costs nothing, because push re-sends the reset value either way.
 */
function omitResetMetadata(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (COMPONENT_DEFAULTS[key] === value) {
      continue;
    }
    out[key] = value;
  }
  return out;
}

/** Generates `folders.ts`: one `defineFolder` const per remote group, parents first. */
export function generateFoldersFile(resolved: ResolvedFolder[]): string {
  const varByUuid = new Map(resolved.map((r) => [r.folder.uuid, r.varName]));
  const lines: string[] = ["import { defineFolder } from '@storyblok/schema';", ""];
  for (const { folder, varName } of resolved) {
    const parentVar = folder.parent_uuid ? varByUuid.get(folder.parent_uuid) : undefined;
    lines.push(`export const ${varName} = defineFolder({`);
    lines.push(`${INDENT}name: ${quoteString(folder.name)},`);
    if (parentVar) {
      lines.push(`${INDENT}parent: ${parentVar},`);
    }
    lines.push("});");
    lines.push("");
  }
  return lines.join("\n");
}

const KNOWN_ICONS: ReadonlySet<unknown> = new Set([...BLOCK_ICONS, ...LEGACY_BLOCK_ICONS]);

/**
 * Generates a full TypeScript file for a component with `defineBlock()`.
 *
 * Strips API-assigned fields; schema fields become an ordered `fields:` array of
 * `defineField()` calls (sorted by `pos`). `component_group_uuid` is dropped —
 * groups are a UI concern and aren't part of a content-shape definition; when the
 * component belonged to a remote group, `folderRef` re-encodes it as an explicit
 * `folder: <folderVar>` reference (import path adjusted for its group depth).
 *
 * `folderVarByUuid` maps remote group uuids to their `folders.ts` var names so a
 * field's group whitelist is emitted as `allow: [<folderVar>]` (symmetric with a
 * block-name `allow`) instead of raw uuids; every referenced folder is imported
 * from the same `folders.ts` alongside the block's own folder ref.
 *
 * `tagNameById` maps the space's block tag ids to their names, so the block's own
 * tags are emitted as `tags: ['<name>']` and a field's tag list as
 * `allow: [{ tag: '<name>' }]`. Tag ids are space-local; the names are what make
 * the generated schema pushable to another space.
 */
export function generateComponentFile(
  component: Component,
  varName?: string,
  folderRef?: { varName: string; segments: string[] },
  folderVarByUuid?: Map<string, string>,
  tagNameById?: Map<string, string>,
): string {
  const lines: string[] = [];
  const schema = isRecord(component.schema)
    ? (component.schema as Record<string, Record<string, unknown>>)
    : {};
  const sortedFields = sortSchemaByPos(schema);

  lines.push("import {");
  lines.push("  defineBlock,");
  if (sortedFields.length > 0) {
    lines.push("  defineField,");
  }
  lines.push("} from '@storyblok/schema';");
  lines.push("");

  // A block sits at `blocks/<...group segments>/<name>.ts`; every folder var it
  // references lives in the root `folders.ts`, so all imports share one relative
  // path derived from the block's own group depth (0 when ungrouped).
  const blockDepth = folderRef?.segments.length ?? 0;
  const folderVars = [
    ...new Set([
      ...(folderRef ? [folderRef.varName] : []),
      ...collectRestrictionFolderVars(schema, folderVarByUuid),
    ]),
  ].sort();
  if (folderVars.length > 0) {
    const rel = "../".repeat(blockDepth + 1);
    lines.push(`import { ${folderVars.join(", ")} } from '${rel}folders';`);
    lines.push("");
  }

  const resolvedVarName = varName ?? componentVarName(component.name);
  lines.push(`export const ${resolvedVarName} = defineBlock({`);

  const clean = omitResetMetadata(
    omitEmptyArrays(
      stripKeys(component as unknown as Record<string, unknown>, COMPONENT_STRIP_KEYS),
    ),
  );

  // The group is encoded by the directory layout / folder ref, never emitted on the block.
  delete clean.component_group_uuid;

  // Block tags are emitted by name, the identity push resolves against the
  // target space. An id with no known tag keeps the raw list: it is still valid
  // in the space it was read from, and inventing a name would be worse.
  const tagNames = resolveTagRefs(clean.internal_tag_ids, tagNameById);
  if (tagNames) {
    delete clean.internal_tag_ids;
    clean.tags = tagNames.map((ref) => ref.tag);
  }

  // Enforce property order: name, display_name, is_root, is_nestable, folder, then rest, fields last
  const orderedKeys: string[] = [];
  if (clean.name !== undefined) {
    orderedKeys.push("name");
  }
  if (clean.display_name !== undefined) {
    orderedKeys.push("display_name");
  }
  if (clean.is_root !== undefined) {
    orderedKeys.push("is_root");
  }
  if (clean.is_nestable !== undefined) {
    orderedKeys.push("is_nestable");
  }

  const prefixKeyCount = orderedKeys.length;

  const handled = new Set(["name", "display_name", "is_root", "is_nestable", "schema"]);
  for (const key of Object.keys(clean).sort()) {
    if (!handled.has(key)) {
      orderedKeys.push(key);
    }
  }

  orderedKeys.forEach((key, i) => {
    if (key === "icon" && !KNOWN_ICONS.has(clean.icon)) {
      // A space can hold any icon name, but `defineBlock` only accepts known ones.
      lines.push(
        `${INDENT}// Untyped: this version of \`@storyblok/schema\` doesn't know this icon. Use a name from`,
        `${INDENT}// \`BLOCK_ICONS\`, or update the package if the editor offers this icon.`,
        `${INDENT}...({ icon: ${formatValue(clean.icon, 1)} } as object),`,
      );
    } else {
      lines.push(`${INDENT}${key}: ${formatValue(clean[key], 1)},`);
    }
    // The folder ref is emitted right after the fixed name/display_name/is_root/
    // is_nestable block, regardless of which of those keys are actually present.
    if (folderRef && i === prefixKeyCount - 1) {
      lines.push(`${INDENT}folder: ${folderRef.varName},`);
    }
  });

  if (folderRef && prefixKeyCount === 0) {
    lines.push(`${INDENT}folder: ${folderRef.varName},`);
  }

  // Schema fields — emitted as an ordered `fields:` array of `defineField('name', {...})` calls.
  // `defineBlock` requires `fields`, so a block without a schema gets an empty list.
  if (sortedFields.length > 0) {
    lines.push(`${INDENT}fields: [`);
    for (const [fieldName, fieldData] of sortedFields) {
      const fieldCode = generateFieldCode(fieldName, fieldData, 2, folderVarByUuid, tagNameById);
      lines.push(`${INDENT}${INDENT}${fieldCode},`);
    }
    lines.push(`${INDENT}],`);
  } else {
    lines.push(`${INDENT}fields: [],`);
  }

  lines.push("});");
  lines.push("");

  return lines.join("\n");
}

/**
 * Generates a full TypeScript file for a datasource with `defineDatasource()`.
 * Strips API-assigned fields (id, created_at, updated_at) and drops empty-array
 * fields the space never set (e.g. `dimensions: []`, which MAPI returns even
 * when unset) so they aren't emitted as noise in a hand-editable definition.
 */
export function generateDatasourceFile(datasource: Datasource, varName?: string): string {
  const lines: string[] = [];

  lines.push("import { defineDatasource } from '@storyblok/schema';");
  lines.push("");

  const resolvedVarName = varName ?? datasourceVarName(datasource.name);
  lines.push(`export const ${resolvedVarName} = defineDatasource({`);

  const clean = omitEmptyArrays(
    stripKeys(datasource as unknown as Record<string, unknown>, DATASOURCE_STRIP_KEYS),
  );

  // Enforce property order: name, slug, then rest
  if (clean.name !== undefined) {
    lines.push(`${INDENT}name: ${formatValue(clean.name, 1)},`);
  }
  if (clean.slug !== undefined) {
    lines.push(`${INDENT}slug: ${formatValue(clean.slug, 1)},`);
  }

  const handled = new Set(["name", "slug"]);
  for (const [key, value] of Object.entries(clean).sort(([a], [b]) => a.localeCompare(b))) {
    if (!handled.has(key)) {
      lines.push(`${INDENT}${key}: ${formatValue(value, 1)},`);
    }
  }

  lines.push("});");
  lines.push("");

  return lines.join("\n");
}

/**
 * Generates a `schema.ts` file that combines the schema object, types, and Story
 * alias. Blocks are imported from their group subdirectory (via each resolved
 * component's `segments`); the schema object exports `{ blocks, datasources,
 * folders, fieldPlugins }` — folders and field plugins are only included when
 * the space has them.
 */
export function generateSchemaFile(
  components: ResolvedComponent[],
  datasources: ResolvedDatasource[],
  folders: ResolvedFolder[] = [],
  fieldPlugins: ResolvedFieldPlugin[] = [],
): string {
  const lines: string[] = [];

  // Import the defineSchema helper and the Schema/Story type helpers
  lines.push("import { defineSchema } from '@storyblok/schema';");
  lines.push(
    "import type { Schema as InferSchema, Story as InferStory } from '@storyblok/schema';",
  );
  // `BlockContent` only backs the block helpers below, which a space with no
  // components does not get. Importing it regardless trips `noUnusedLocals`.
  lines.push(
    components.length > 0
      ? "import type { BlockContent, MapiStory as InferStoryMapi } from '@storyblok/schema';"
      : "import type { MapiStory as InferStoryMapi } from '@storyblok/schema';",
  );
  const officialFieldPluginVars = fieldPlugins
    .filter((plugin) => plugin.kind === "official")
    .map((plugin) => plugin.varName);
  if (officialFieldPluginVars.length > 0) {
    lines.push(
      `import { ${officialFieldPluginVars.join(", ")} } from '@storyblok/schema/field-plugins';`,
    );
  }
  lines.push("");

  // Import blocks from their (slugified) group subdirectory — local
  // organization that mirrors the remote groups; `schema push` ignores it.
  for (const { varName, fileName, segments } of components) {
    const subPath = segments.length > 0 ? `${segments.join("/")}/` : "";
    lines.push(`import { ${varName} } from './blocks/${subPath}${fileName}';`);
  }

  // Import datasources
  for (const { varName, fileName } of datasources) {
    lines.push(`import { ${varName} } from './datasources/${fileName}';`);
  }

  // Import folders (only when the space has remote groups)
  if (folders.length > 0) {
    lines.push(`import { ${folders.map((f) => f.varName).join(", ")} } from './folders';`);
  }

  for (const plugin of fieldPlugins) {
    if (plugin.kind === "placeholder") {
      lines.push(`import { ${plugin.varName} } from './field-plugins/${plugin.fileName}';`);
    }
  }

  lines.push("");

  // Export schema object
  lines.push("export const schema = defineSchema({");

  if (components.length > 0) {
    lines.push("  blocks: {");
    for (const { varName } of components) {
      lines.push(`    ${varName},`);
    }
    lines.push("  },");
  }

  if (datasources.length > 0) {
    lines.push("  datasources: {");
    for (const { varName } of datasources) {
      lines.push(`    ${varName},`);
    }
    lines.push("  },");
  }

  if (folders.length > 0) {
    lines.push("  folders: {");
    for (const { varName } of folders) {
      lines.push(`    ${varName},`);
    }
    lines.push("  },");
  }

  if (fieldPlugins.length > 0) {
    lines.push("  fieldPlugins: {");
    for (const { varName } of fieldPlugins) {
      lines.push(`    ${varName},`);
    }
    lines.push("  },");
  }

  lines.push("});");
  lines.push("");

  // Schema and Blocks types derived via Schema helper. `FieldPlugins` is
  // threaded through the story types so registering a field plugin later is a
  // one-line change; with none registered it resolves to an empty map and costs
  // nothing.
  lines.push("export type Schema = InferSchema<typeof schema>;");
  lines.push("export type Blocks = Schema['blocks'];");
  lines.push("export type FieldPlugins = Schema['fieldPlugins'];");
  lines.push("export type Story = InferStory<Blocks, FieldPlugins>;");
  lines.push("export type StoryMapi = InferStoryMapi<Blocks, FieldPlugins>;");

  if (components.length > 0) {
    lines.push("");
    lines.push('// Type a component\'s props by block name: `Block<"hero">`.');
    lines.push("export type Block<TName extends Blocks['name']> = BlockContent<");
    lines.push("  Extract<Blocks, { name: TName }>,");
    lines.push("  Blocks,");
    lines.push("  FieldPlugins");
    lines.push(">;");
    lines.push("");
    lines.push("// Loose union of every block's content, for a dynamic component dispatcher.");
    lines.push("export type AnyBlock = BlockContent<Blocks, Blocks, FieldPlugins>;");
  }

  lines.push("");

  return lines.join("\n");
}
