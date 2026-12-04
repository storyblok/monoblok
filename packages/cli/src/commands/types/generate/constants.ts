/** Base file name `--target schema` writes when `--filename` is unset. */
export const DEFAULT_SCHEMA_TYPES_FILENAME = "storyblok-schema";

/**
 * Base file name the legacy generator writes when `--filename` is unset.
 *
 * Shared with `--target schema`, which warns when `--filename` aims it at this
 * name, so the two generators cannot overwrite each other unnoticed.
 */
export const DEFAULT_COMPONENT_TYPES_FILENAME = "storyblok-components";

/**
 * Where `--target schema` looks for `defineFieldPlugin` declarations when
 * `--field-plugins` is unset, relative to the CLI base path (`--path`).
 * `schema init` writes its entry file here by default.
 */
export const SCHEMA_ENTRY_RELATIVE_PATH = "schema/schema.ts";

/**
 * What `types generate` generates types for, chosen with `--target`.
 *
 * - `classic`: the `json-schema-to-typescript` generator, from pulled component files.
 * - `schema`: `@storyblok/schema` types, from the space's blocks.
 */
export const TYPES_TARGETS = ["classic", "schema"] as const;
export type TypesTarget = (typeof TYPES_TARGETS)[number];

export interface GenerateTypesOptions {
  separateFiles?: boolean;
  strict?: boolean;
  typePrefix?: string;
  typeSuffix?: string;
  filename?: string;
  path?: string;
  suffix?: string;
  customFieldsParser?: string;
  compilerOptions?: string;
  /** What to generate types for. Commander defaults it to `classic`. */
  target?: TypesTarget;
  /** Path to a module exporting `defineFieldPlugin` declarations. */
  fieldPlugins?: string;
}
