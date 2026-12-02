/**
 * TypeScript source generation for `.before.ts` snapshots and `defineMigration`
 * files, plus the `defineField` serializer, naming helpers, coercion table, and
 * migration ids they share with the Storyblok CLI. Functions return source
 * strings, so importing this module works in any runtime.
 *
 * @internal Not meant for applications, but covered by semver: a published CLI
 * imports it across a version range. Semver covers the functions, not the text
 * of the source they generate.
 */
export { nextMigrationId } from "../migrations/load-migrations";
export { coercionBetween } from "../migrations/ops";
export { formatValue, INDENT, isIdentifier, quoteString } from "./format";
export {
  collectRestrictionFolderVars,
  generateFieldCode,
  omitEmptyArrays,
  resolveFieldRestriction,
  resolveTagRefs,
  sortSchemaByPos,
  stripKeys,
  toLayoutDslField,
} from "./field";
export type { FieldRestriction, TagRef } from "./field";
export { partitionFieldOptions } from "./field-options";
export { generateMigrationSource } from "./migration-source";
export type { GenerateMigrationSourceOptions, MigrationOpSource } from "./migration-source";
export { componentVarName, resolveVarNames, toCamelCaseIdentifier } from "./names";
export { generateSnapshot } from "./snapshot";
export type { GenerateSnapshotOptions, WireComponent, WireFolder } from "./snapshot";
