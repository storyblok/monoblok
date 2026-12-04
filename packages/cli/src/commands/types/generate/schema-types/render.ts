import { relative } from "pathe";

import { resolveVarNames, toCamelCaseIdentifier } from "@storyblok/schema/internal/codegen";

import { componentFileName, resolveFileNames } from "../../../schema/init/generate-code";
import { toDeclarationFileName, toDeclarationImportSpecifier } from "../filename";
import type { FieldPluginsSource } from "./field-plugins";
import type { SerializedBlock } from "./serialize";

/** Prefix/suffix applied to every emitted type name. */
export interface NameOptions {
  typePrefix?: string;
  typeSuffix?: string;
}

/**
 * Every name the generated file declares. Resolved once so declarations and
 * internal references can never drift apart under `--type-prefix`/`--type-suffix`.
 */
export interface EmittedNames {
  blocks: string;
  schema: string;
  fieldPlugins: string;
  block: string;
  anyBlock: string;
  story: string;
  storyMapi: string;
  /** Technical component name → its definition type name. */
  definitionByComponent: Map<string, string>;
  /**
   * Local bindings for imported names, kept apart from the public names above.
   * See {@link allocateImportAliases}.
   */
  imports: ImportAliases;
}

/** Local binding of each name the generated file imports. */
export interface ImportAliases {
  blockContent: string;
  inferSchema: string;
  inferStory: string;
  inferStoryMapi: string;
}

export interface RenderOptions extends NameOptions {
  blocks: SerializedBlock[];
  fieldPlugins: FieldPluginsSource;
  /** Posix specifier from the output file to the field-plugins module. */
  fieldPluginsImportPath?: string;
  space: string;
}

/**
 * PascalCase identifier for a component name, shared with `schema init`'s naming
 * so symbols are stripped the same way. Storyblok accepts component names
 * starting with a digit (`2_col`); `toCamelCaseIdentifier` prefixes those with
 * `_`, since an unguarded `2Col…` would make the whole emitted file unparseable.
 */
function toPascalCaseIdentifier(name: string): string {
  const camel = toCamelCaseIdentifier(name);
  return camel[0]!.toUpperCase() + camel.slice(1);
}

function decorate(base: string, options: NameOptions): string {
  return `${options.typePrefix ?? ""}${base}${options.typeSuffix ?? ""}`;
}

/**
 * Picks a local binding for every imported type that no declared type uses.
 *
 * Imports and declarations share one scope, so `--type-prefix Infer` would
 * otherwise declare `InferStory` next to the `Story as InferStory` import, and
 * `--type-suffix Content` would declare `BlockContent` next to the imported one.
 * Either is a duplicate identifier, in a file the user is told not to edit. The
 * preferred binding is kept whenever it is free, so output only changes for the
 * prefixes and suffixes that would have broken it.
 */
function allocateImportAliases(declared: ReadonlySet<string>): ImportAliases {
  const taken = new Set(declared);
  const allocate = (preferred: string): string => {
    let alias = preferred;
    for (let n = 2; taken.has(alias); n++) {
      alias = `${preferred}${n}`;
    }
    taken.add(alias);
    return alias;
  };
  return {
    blockContent: allocate("BlockContent"),
    inferSchema: allocate("InferSchema"),
    inferStory: allocate("InferStory"),
    inferStoryMapi: allocate("InferStoryMapi"),
  };
}

/**
 * Resolves the emitted names for a set of components. Definition names are
 * `<Pascal>BlockDefinition`; components whose names collapse to the same
 * PascalCase identifier (e.g. `teaser-list` and `teaser_list`) get a numeric
 * suffix via {@link resolveVarNames} so the file never declares a duplicate.
 */
export function buildNames(componentNames: string[], options: NameOptions): EmittedNames {
  const bases = resolveVarNames(
    componentNames,
    (name) => `${toPascalCaseIdentifier(name)}BlockDefinition`,
  );
  const surface = {
    blocks: decorate("Blocks", options),
    schema: decorate("Schema", options),
    fieldPlugins: decorate("FieldPlugins", options),
    block: decorate("Block", options),
    anyBlock: decorate("AnyBlock", options),
    story: decorate("Story", options),
    storyMapi: decorate("StoryMapi", options),
  };
  // Assumes component names are unique, which MAPI enforces per space, so two
  // components can never collapse into the same map entry here.
  const definitionByComponent = new Map(
    componentNames.map((name, i) => [name, decorate(bases[i], options)]),
  );
  return {
    ...surface,
    definitionByComponent,
    imports: allocateImportAliases(
      new Set([...Object.values(surface), ...definitionByComponent.values()]),
    ),
  };
}

/** `name`, or `name as alias` when the local binding differs. */
function importSpecifier(name: string, alias: string): string {
  return name === alias ? name : `${name} as ${alias}`;
}

/**
 * A single-quoted TypeScript string literal. Module paths come from the user's
 * file system, so a quote or backslash in one must not end the literal early.
 */
function toStringLiteral(value: string): string {
  return `'${JSON.stringify(value).slice(1, -1).replaceAll('\\"', '"').replaceAll("'", "\\'")}'`;
}

/**
 * TypeScript source extensions mapped to the module extension an importer must
 * write. TypeScript resolves `./x.js` to `x.ts`, so the emitted specifier names
 * the *output* file even though the module on disk is TypeScript.
 */
const IMPORT_EXTENSION_BY_SOURCE_EXTENSION: ReadonlyArray<readonly [RegExp, string]> = [
  [/\.tsx?$/, ".js"],
  [/\.mts$/, ".mjs"],
  [/\.cts$/, ".cjs"],
];

/**
 * Builds a posix relative import specifier.
 *
 * The extension is rewritten rather than stripped: an extension-less relative
 * specifier is an error under `moduleResolution: node16`/`nodenext` in an ESM
 * package (TS2835), and this file is generated code the user is told not to
 * edit, so they have no way to repair it. A `.js`-style specifier resolves under
 * every mode, including `bundler` and legacy `node10`, so this is strictly wider
 * than the extension-less form. A module that already has a JavaScript
 * extension keeps it.
 */
export function toRelativeImport(fromDir: string, toFile: string): string {
  const path = relative(fromDir, toFile);
  const mapping = IMPORT_EXTENSION_BY_SOURCE_EXTENSION.find(([pattern]) => pattern.test(path));
  const specifier = mapping === undefined ? path : path.replace(mapping[0], mapping[1]);
  return specifier.startsWith(".") ? specifier : `./${specifier}`;
}

/** The file header, identical across single-file and separate-file output. */
export function renderHeader(space: string): string[] {
  return [
    "// This file was generated by the Storyblok CLI. Do not edit by hand.",
    `// Space: ${space}`,
    "",
  ];
}

/**
 * Whether the emitted file derives `FieldPlugins` from a user module, as opposed
 * to declaring it empty.
 *
 * Both the `@storyblok/schema` import line and the `FieldPlugins` declaration
 * must agree on this: `InferSchema` is used by exactly the branches that import
 * the user module, so deciding it once is what keeps the file from importing a
 * name it never references.
 */
function usesUserFieldPlugins(
  options: Pick<RenderOptions, "fieldPlugins" | "fieldPluginsImportPath">,
): boolean {
  return options.fieldPlugins.kind !== "none" && options.fieldPluginsImportPath !== undefined;
}

/**
 * The `@storyblok/schema` import line. `InferStory`/`InferStoryMapi` back the
 * always-emitted `Story`/`StoryMapi` aliases; `InferSchema` is only consumed
 * when {@link renderFieldPlugins} imports a user module. Names stay
 * alphabetically ordered either way.
 */
function renderSchemaImport(
  options: Pick<RenderOptions, "fieldPlugins" | "fieldPluginsImportPath">,
  { imports }: EmittedNames,
): string {
  const names = [
    importSpecifier("BlockContent", imports.blockContent),
    importSpecifier("MapiStory", imports.inferStoryMapi),
  ];
  if (usesUserFieldPlugins(options)) {
    names.push(importSpecifier("Schema", imports.inferSchema));
  }
  names.push(importSpecifier("Story", imports.inferStory));
  return `import type { ${names.join(", ")} } from '@storyblok/schema';`;
}

/**
 * Renders the `FieldPlugins` declaration plus the import it needs.
 *
 * Both accepted module shapes resolve through `@storyblok/schema`'s `Schema`
 * helper, so the `fieldType → value` mapping is derived by the library rather
 * than reconstructed here. A bare `fieldPlugins` record is wrapped in a
 * synthetic schema whose `blocks` is `Record<string, never>`, `never` satisfies
 * the `Record<string, Block>` constraint, and the wrapper's `blocks` is never read.
 */
function renderFieldPlugins(
  options: RenderOptions,
  names: EmittedNames,
): { imports: string[]; declaration: string } {
  const { fieldPlugins, fieldPluginsImportPath } = options;
  const { imports } = names;

  if (!usesUserFieldPlugins(options) || fieldPluginsImportPath === undefined) {
    return {
      imports: [],
      declaration: `export type ${names.fieldPlugins} = Record<never, never>;`,
    };
  }

  if (fieldPlugins.kind === "schema") {
    return {
      imports: [
        `import type { schema as userSchema } from ${toStringLiteral(fieldPluginsImportPath)};`,
      ],
      declaration: `export type ${names.fieldPlugins} = ${imports.inferSchema}<typeof userSchema>['fieldPlugins'];`,
    };
  }

  return {
    imports: [
      `import type { fieldPlugins as userFieldPlugins } from ${toStringLiteral(fieldPluginsImportPath)};`,
    ],
    declaration: `export type ${names.fieldPlugins} = ${imports.inferSchema}<{ blocks: Record<string, never>; fieldPlugins: typeof userFieldPlugins }>['fieldPlugins'];`,
  };
}

/**
 * Renders the shared surface: `Blocks`, `FieldPlugins`, `Schema`, the
 * name-keyed `Block<TName>` helper, `AnyBlock`, and the story aliases.
 *
 * `Block<TName>` is the user-facing type (`Block<'hero'>`); the definition types
 * it indexes into are plumbing for the CAPI/MAPI helpers, `withTypes<Schema>()`,
 * `BlockContent`, `Story`.
 */
function renderSurface(
  names: EmittedNames,
  definitionNames: string[],
  fieldPluginsDeclaration: string,
): string[] {
  const { blockContent, inferStory, inferStoryMapi } = names.imports;
  return [
    `export type ${names.blocks} = ${definitionNames.join(" | ")};`,
    "",
    fieldPluginsDeclaration,
    "",
    `export type ${names.schema} = { blocks: ${names.blocks}; fieldPlugins: ${names.fieldPlugins} };`,
    "",
    `export type ${names.block}<TName extends ${names.blocks}['name']> = ${blockContent}<Extract<${names.blocks}, { name: TName }>, ${names.blocks}, ${names.fieldPlugins}>;`,
    "",
    `export type ${names.anyBlock} = ${blockContent}<${names.blocks}, ${names.blocks}, ${names.fieldPlugins}>;`,
    "",
    // The registry is passed explicitly: when every block is a root block,
    // `InferStory` reads the first argument as "content types only" and nested
    // `bloks` would otherwise lose their typing.
    `export type ${names.story} = ${inferStory}<${names.blocks}, ${names.fieldPlugins}, ${names.blocks}>;`,
    `export type ${names.storyMapi} = ${inferStoryMapi}<${names.blocks}, ${names.fieldPlugins}, ${names.blocks}>;`,
    "",
  ];
}

/** Renders the whole surface plus every definition type into one file. */
export function renderSchemaTypes(options: RenderOptions): string {
  const componentNames = options.blocks.map((block) => block.componentName);
  const names = buildNames(componentNames, options);
  const fieldPlugins = renderFieldPlugins(options, names);

  const lines = [
    ...renderHeader(options.space),
    renderSchemaImport(options, names),
    ...fieldPlugins.imports,
    "",
  ];

  for (const block of options.blocks) {
    lines.push(
      `export type ${names.definitionByComponent.get(block.componentName)!} = ${block.definitionBody};`,
    );
    lines.push("");
  }

  const definitionNames = componentNames.map((name) => names.definitionByComponent.get(name)!);
  lines.push(...renderSurface(names, definitionNames, fieldPlugins.declaration));

  return lines.join("\n");
}

/**
 * Renders one file per block definition plus the main file holding the shared
 * surface. Definition literals never reference each other, so the split needs
 * no cross-imports between block files, only the main file imports them.
 *
 * Returns posix relative paths so the caller can join them onto the output
 * directory; keys are stable across platforms.
 */
export function renderSeparateFiles(
  options: RenderOptions & { filename: string },
): Map<string, string> {
  const componentNames = options.blocks.map((block) => block.componentName);
  const names = buildNames(componentNames, options);
  const fieldPlugins = renderFieldPlugins(options, names);
  const fileNames = resolveFileNames(componentNames.map((name) => componentFileName(name)));

  const files = new Map<string, string>();

  options.blocks.forEach((block, index) => {
    const typeName = names.definitionByComponent.get(block.componentName)!;
    files.set(
      `blocks/${fileNames[index]}.d.ts`,
      [
        ...renderHeader(options.space),
        `export type ${typeName} = ${block.definitionBody};`,
        "",
      ].join("\n"),
    );
  });

  const definitionNames = componentNames.map((name) => names.definitionByComponent.get(name)!);
  const mainLines = [
    ...renderHeader(options.space),
    renderSchemaImport(options, names),
    ...fieldPlugins.imports,
    ...definitionNames.map(
      (typeName, index) =>
        `import type { ${typeName} } from ${toStringLiteral(`./blocks/${toDeclarationImportSpecifier(fileNames[index])}`)};`,
    ),
    "",
    ...renderSurface(names, definitionNames, fieldPlugins.declaration),
  ];
  files.set(toDeclarationFileName(options.filename), mainLines.join("\n"));

  return files;
}
