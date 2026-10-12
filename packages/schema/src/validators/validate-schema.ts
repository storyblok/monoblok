import type { SchemaFieldLike, SchemaLike } from "./shapes";
import type { ValidationIssue, ValidationResult } from "./types";
import { FIELD_TYPES, isLayoutFieldType } from "../field-types";
import {
  DERIVED_RESTRICTION_KEYS,
  type DerivedRestrictionKey,
  EDITOR_RESTRICT_TYPES,
  TAG_LIST_KEYS,
} from "../restrictions";
import { isRecord, toValues } from "./shapes";

const FIELD_TYPE_LIST = FIELD_TYPES.map((value) => `"${value}"`).join(", ");

// TypeScript flags a deprecated key in completions and hover only, never once
// it is written into an object literal, so these warnings are what surface it.
const DEPRECATED_FIELD_KEY_FIXES = {
  component_whitelist: 'Use "allow" with block names or `defineBlock` refs instead.',
  component_group_whitelist: 'Use "allow" with `defineFolder` refs instead.',
  component_tag_whitelist: 'Use "allow" with `{ tag: name }` entries instead.',
  component_denylist: 'Use "deny" with block names or `defineBlock` refs instead.',
  component_group_denylist: 'Use "deny" with `defineFolder` refs instead.',
  component_tag_denylist: 'Use "deny" with `{ tag: name }` entries instead.',
  restrict_components: 'Remove it: "allow" and "deny" derive it.',
} as const satisfies Record<DerivedRestrictionKey, string>;

const DEPRECATED_BLOCK_KEY_FIXES = {
  component_group_uuid: 'Use "folder" with a `defineFolder` ref or display path instead.',
  internal_tag_ids: 'Use "tags" with tag names instead.',
} as const;

function deprecatedKeysIn<T extends Record<string, string>>(
  entity: Partial<Record<keyof T, unknown>>,
  fixes: T,
): (keyof T & string)[] {
  return (Object.keys(fixes) as (keyof T & string)[]).filter((key) => entity[key] !== undefined);
}

function isConditionallyRequired(field: SchemaFieldLike): boolean {
  const settings: unknown = field.conditional_settings;
  if (!Array.isArray(settings)) {
    return false;
  }
  return settings.some(
    (setting: unknown) =>
      isRecord(setting) &&
      Array.isArray(setting.modifications) &&
      setting.modifications.some(
        (modification: unknown) => isRecord(modification) && modification.required === true,
      ),
  );
}

function requiredLayoutFieldKeys(field: SchemaFieldLike): ("required" | "conditional_settings")[] {
  const keys: ("required" | "conditional_settings")[] = [];
  if (!isLayoutFieldType(field.type)) {
    return keys;
  }
  if (field.required === true) {
    keys.push("required");
  }
  if (isConditionallyRequired(field)) {
    keys.push("conditional_settings");
  }
  return keys;
}

const DIMENSION_IDENTITY_KEYS = ["name", "entry_value"] as const;

function validateDimensions(slug: string, dimensions: unknown): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const entity = `datasource:${slug}`;
  if (dimensions === undefined) {
    return issues;
  }
  // `schema push` reads anything but an array as no dimensions, and deletes
  // every dimension the space holds.
  if (!Array.isArray(dimensions)) {
    issues.push({
      severity: "error",
      code: "invalid_datasource_dimensions",
      path: ["datasources", slug, "dimensions"],
      entity,
      message: `Datasource "${slug}" has "dimensions" that is not an array.`,
    });
    return issues;
  }

  // The Management API rejects a blank `name` or `entry_value`, but only once
  // the push is underway, after other entities may already have been written.
  dimensions.forEach((dimension: unknown, index) => {
    if (!isRecord(dimension)) {
      issues.push({
        severity: "error",
        code: "invalid_dimension",
        path: ["datasources", slug, "dimensions", index],
        entity,
        message: `Dimension at index ${index} on datasource "${slug}" is not an object.`,
      });
      return;
    }
    for (const key of DIMENSION_IDENTITY_KEYS) {
      const value = dimension[key];
      if (typeof value !== "string" || value.trim() === "") {
        issues.push({
          severity: "error",
          code: `invalid_dimension_${key}`,
          path: ["datasources", slug, "dimensions", index, key],
          entity,
          message: `Dimension at index ${index} on datasource "${slug}" is missing a non-empty string "${key}".`,
        });
      }
    }
  });

  // The Management API checks a dimension's `name` and `entry_value` only
  // against stored dimensions, so dimensions that share one and are created in
  // the same request reach the space unchallenged. A schema mirroring a space
  // that already holds such duplicates is reported too, although `schema push`
  // leaves untouched duplicates alone: editors cannot tell the two apart.
  for (const key of DIMENSION_IDENTITY_KEYS) {
    const seen = new Set<string>();
    const reported = new Set<string>();
    for (const dimension of dimensions) {
      const value: unknown = isRecord(dimension) ? dimension[key] : undefined;
      if (typeof value !== "string" || value.trim() === "") {
        continue;
      }
      if (seen.has(value) && !reported.has(value)) {
        reported.add(value);
        issues.push({
          severity: "error",
          code: `duplicate_dimension_${key}`,
          path: ["datasources", slug, "dimensions"],
          entity,
          message: `Duplicate dimension ${key} "${value}" on datasource "${slug}".`,
        });
      }
      seen.add(value);
    }
  }

  return issues;
}

/**
 * Validates a schema definition without throwing. Checks structural identity
 * (missing or duplicate block names, field names, and datasource names and
 * slugs; missing or duplicate dimension names and entry values) and cross-references
 * (every `allow` entry resolves to a defined block; every field `datasource`
 * resolves to a defined datasource; every field declares a known `type`;
 * every `custom` field's `field_type` resolves to a registered field plugin; no
 * field mixes `allow`/`deny` with the wire restriction keys they derive; no
 * layout field is required, statically or by a condition). Warns about
 * deprecated keys that have a space-independent replacement.
 *
 * @example
 * const result = validateSchema({ blocks: { hero }, datasources: { colors } });
 * if (!result.ok) console.error(result.issues);
 */
export function validateSchema(schema: SchemaLike): ValidationResult {
  const issues: ValidationIssue[] = [];
  const blocks = toValues(schema.blocks);
  const datasources = toValues(schema.datasources);
  const fieldPlugins = toValues(schema.fieldPlugins);

  const fieldPluginTypes = new Set<string>();
  for (const plugin of fieldPlugins) {
    const fieldType = plugin?.fieldType;
    if (typeof fieldType === "string") {
      fieldPluginTypes.add(fieldType);
    }
  }

  const datasourceSlugs = new Set<string>();
  // `schema push` diffs local against remote datasources by `name`, so a name is
  // an identity just like a slug: it has to exist, and it has to be unique.
  const datasourceNames = new Set<string>();
  for (let index = 0; index < datasources.length; index++) {
    const datasource = datasources[index];
    const slug = datasource?.slug;
    // A datasource without a usable slug has no identity: it cannot be pushed,
    // and no option field can reference it. Reported against `schema`, since
    // there is no slug to attribute the issue to.
    if (typeof slug !== "string" || slug.trim() === "") {
      issues.push({
        severity: "error",
        code: "invalid_datasource_slug",
        path: ["datasources", index],
        entity: "schema",
        message: `Datasource at index ${index} is missing a non-empty string "slug".`,
      });
      continue;
    }
    if (datasourceSlugs.has(slug)) {
      issues.push({
        severity: "error",
        code: "duplicate_datasource_slug",
        path: ["datasources", slug],
        entity: `datasource:${slug}`,
        message: `Duplicate datasource slug "${slug}".`,
      });
    }
    datasourceSlugs.add(slug);
    issues.push(...validateDimensions(slug, datasource?.dimensions));

    // Attributed to this datasource rather than to the one it collides with:
    // the second claimant is the one that has to be renamed.
    const name = datasource?.name;
    if (typeof name !== "string" || name.trim() === "") {
      issues.push({
        severity: "error",
        code: "invalid_datasource_name",
        path: ["datasources", slug, "name"],
        entity: `datasource:${slug}`,
        message: `Datasource "${slug}" is missing a non-empty string "name".`,
      });
      continue;
    }
    if (datasourceNames.has(name)) {
      issues.push({
        severity: "error",
        code: "duplicate_datasource_name",
        path: ["datasources", slug, "name"],
        entity: `datasource:${slug}`,
        message:
          `Duplicate datasource name "${name}" on datasource "${slug}". ` +
          `\`schema push\` matches datasources by name, so the two would collide.`,
      });
    }
    datasourceNames.add(name);
  }

  const blockNames = new Set<string>();
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index];
    const name = block?.name;
    // A block without a usable name has no identity: it cannot be pushed, and no
    // `allow` entry can reference it. Reported against `schema`, since there is
    // no name to attribute the issue to — and so no consumer has to render an
    // entity heading for a nameless block.
    if (typeof name !== "string" || name.trim() === "") {
      issues.push({
        severity: "error",
        code: "invalid_block_name",
        path: ["blocks", index],
        entity: "schema",
        message: `Block at index ${index} is missing a non-empty string "name".`,
      });
      continue;
    }
    if (blockNames.has(name)) {
      issues.push({
        severity: "error",
        code: "duplicate_block_name",
        path: ["blocks", name],
        entity: `block:${name}`,
        message: `Duplicate block name "${name}".`,
      });
    }
    blockNames.add(name);
  }

  // Field-level checks run after the name/slug sets are fully populated so that
  // forward and circular references (resolved by name) validate correctly.
  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex++) {
    const block = blocks[blockIndex];
    const name = block?.name;
    const named = typeof name === "string" && name.trim() !== "";
    // A nameless block is already reported above; its fields are still checked,
    // but attributed to `schema` and located by index so no issue carries an
    // empty entity name or an empty path segment.
    const blockName = named ? name : "";
    const blockLabel = named ? `block "${blockName}"` : `the block at index ${blockIndex}`;
    const blockEntity = named ? `block:${blockName}` : "schema";
    const blockKey: string | number = named ? blockName : blockIndex;
    // A block names its tags either portably (`tags`) or by raw id
    // (`internal_tag_ids`); push resolves the names and overwrites the ids, so
    // setting both silently drops one. `defineBlock` throws on this; repeat it
    // here for schemas authored in plain JavaScript.
    if (block?.tags !== undefined && block?.internal_tag_ids !== undefined) {
      issues.push({
        severity: "error",
        code: "conflicting_block_tags",
        path: ["blocks", blockKey, "internal_tag_ids"],
        entity: blockEntity,
        message: `${blockLabel.charAt(0).toUpperCase()}${blockLabel.slice(1)} sets "internal_tag_ids" alongside "tags", which replaces it. Keep one of the two.`,
      });
    }

    for (const key of deprecatedKeysIn(block ?? {}, DEPRECATED_BLOCK_KEY_FIXES)) {
      // Beside `tags`, `internal_tag_ids` is already a `conflicting_block_tags` error.
      if (key === "internal_tag_ids" && block?.tags !== undefined) {
        continue;
      }
      issues.push({
        severity: "warning",
        code: "deprecated_key",
        path: ["blocks", blockKey, key],
        entity: blockEntity,
        message: `${blockLabel.charAt(0).toUpperCase()}${blockLabel.slice(1)} sets deprecated "${key}". ${DEPRECATED_BLOCK_KEY_FIXES[key]}`,
      });
    }

    const fieldNames = new Set<string>();
    const fields = block?.fields ?? [];
    for (let index = 0; index < fields.length; index++) {
      const field = fields[index];
      // Flag malformed fields the wire mapper would otherwise silently drop:
      // a non-object entry, or one without a string `name` (its mapping key).
      if (!isRecord(field)) {
        issues.push({
          severity: "error",
          code: "invalid_field",
          path: ["blocks", blockKey, index],
          entity: blockEntity,
          message: `Field at index ${index} in ${blockLabel} is not an object.`,
        });
        continue;
      }
      const fieldName = field.name;
      const fieldLabel =
        typeof fieldName === "string" ? `Field "${fieldName}"` : `Field at index ${index}`;
      if (typeof fieldName === "string") {
        if (fieldNames.has(fieldName)) {
          issues.push({
            severity: "error",
            code: "duplicate_field_name",
            path: ["blocks", blockKey, fieldName],
            entity: blockEntity,
            message: `Duplicate field name "${fieldName}" in ${blockLabel}.`,
          });
        }
        fieldNames.add(fieldName);
      } else {
        issues.push({
          severity: "error",
          code: "missing_field_name",
          path: ["blocks", blockKey, index],
          entity: blockEntity,
          message: `Field at index ${index} in ${blockLabel} is missing a string "name".`,
        });
      }

      for (const allowed of field.allow ?? []) {
        if (typeof allowed === "string" && !blockNames.has(allowed)) {
          issues.push({
            severity: "error",
            code: "unresolved_allow",
            path: ["blocks", blockKey, fieldName ?? index, "allow"],
            entity: blockEntity,
            message: `Field "${fieldName}" allows unknown block "${allowed}".`,
          });
        }
      }

      // A misspelled `deny` entry is worse than a misspelled `allow` one: the
      // allow list still restricts, so the mistake shows up as blocks going
      // missing from the picker, while a deny list that matches nothing silently
      // restricts nothing at all.
      for (const denied of field.deny ?? []) {
        if (typeof denied === "string" && !blockNames.has(denied)) {
          issues.push({
            severity: "error",
            code: "unresolved_deny",
            path: ["blocks", blockKey, fieldName ?? index, "deny"],
            entity: blockEntity,
            message: `Field "${fieldName}" denies unknown block "${denied}".`,
          });
        }
      }

      // The editor reads exactly one restriction dimension per field, so a list
      // naming blocks, folders, and/or tags at once leaves part of itself inert.
      // `defineField` throws on this; repeat it here for plain JavaScript.
      for (const key of ["allow", "deny"] as const) {
        const entries = field[key];
        if (!Array.isArray(entries)) {
          continue;
        }
        const dimensions = new Set(
          entries.map((entry) =>
            isRecord(entry) && typeof entry.folder === "string"
              ? "folder"
              : isRecord(entry) && typeof entry.tag === "string"
                ? "tag"
                : "block",
          ),
        );
        if (dimensions.size > 1) {
          issues.push({
            severity: "error",
            code: "mixed_restriction_dimensions",
            path: ["blocks", blockKey, fieldName ?? index, key],
            entity: blockEntity,
            message: `Field "${fieldName}" mixes block, folder, and tag references in "${key}"; the editor restricts by one of the three, not a combination.`,
          });
        }
      }

      // `schema push` derives the wire restriction keys from `allow`/`deny` and
      // overwrites anything set by hand, so setting both silently drops one of
      // the two. `defineField` rejects this at compile time; repeat it here for
      // consumers authoring schemas in plain JavaScript. A name or folder
      // restriction derives no tag lists, so raw ones beside it are kept as is.
      if (field.allow !== undefined || field.deny !== undefined) {
        const restrictsByTag = [...(field.allow ?? []), ...(field.deny ?? [])].some(
          (entry: unknown) => isRecord(entry) && typeof entry.tag === "string",
        );
        for (const key of DERIVED_RESTRICTION_KEYS) {
          if (field[key] === undefined) {
            continue;
          }
          if (!restrictsByTag && TAG_LIST_KEYS.some((tagKey) => tagKey === key)) {
            continue;
          }
          issues.push({
            severity: "error",
            code: "conflicting_restriction",
            path: ["blocks", blockKey, fieldName ?? index, key],
            entity: blockEntity,
            message: `Field "${fieldName}" sets "${key}" alongside "allow"/"deny", which derives it. Keep one of the two.`,
          });
        }
      }

      // Beside `allow`/`deny`, each of these keys is either a `conflicting_restriction`
      // error or a tag list the DSL cannot express next to a name or folder restriction.
      const deprecatedFieldKeys =
        field.allow !== undefined || field.deny !== undefined
          ? []
          : deprecatedKeysIn(field, DEPRECATED_FIELD_KEY_FIXES);
      for (const key of deprecatedFieldKeys) {
        issues.push({
          severity: "warning",
          code: "deprecated_key",
          path: ["blocks", blockKey, fieldName ?? index, key],
          entity: blockEntity,
          message: `${fieldLabel} in ${blockLabel} sets deprecated "${key}". ${DEPRECATED_FIELD_KEY_FIXES[key]}`,
        });
      }

      // `restrict_type` selects which restriction dimension the editor reads.
      // `allow`/`deny` derive it, so it is only ever set by hand beside the raw
      // restriction lists. A typo silently unrestricts the field, so it is worth
      // flagging. A warning rather than an error: the API never validates this
      // key, so a space can legitimately hand back a value nothing recognizes,
      // and failing a build over what a space already stores would be wrong.
      const restrictType = field.restrict_type;
      if (typeof restrictType === "string" && !EDITOR_RESTRICT_TYPES.includes(restrictType)) {
        issues.push({
          severity: "warning",
          code: "unknown_restrict_type",
          path: ["blocks", blockKey, fieldName ?? index, "restrict_type"],
          entity: blockEntity,
          message: `Field "${fieldName}" sets "restrict_type" to "${restrictType}", which the editor does not recognize; the field's restriction lists are ignored. Expected one of ${EDITOR_RESTRICT_TYPES.map((value) => `"${value}"`).join(", ")}.`,
        });
      }

      // Unlike `restrict_type`, the Management API does validate `type`: it
      // rejects an unknown one, a non-string one, and a missing or blank one
      // alike, so all of them are errors rather than warnings. `defineField`
      // rejects them at compile time; this covers schemas authored in plain
      // JavaScript or assembled at runtime, which reach the validator untyped.
      //
      // FIELD_TYPES ships with this package, so a type the API gains after a
      // release reads as unknown until the specs are regenerated, as it would
      // to the same version's `defineField`.
      const fieldTypeValue = field.type;
      if (
        fieldTypeValue === undefined ||
        fieldTypeValue === null ||
        (typeof fieldTypeValue === "string" && fieldTypeValue.trim() === "")
      ) {
        issues.push({
          severity: "error",
          code: "missing_field_type",
          path: ["blocks", blockKey, fieldName ?? index, "type"],
          entity: blockEntity,
          message: `${fieldLabel} in ${blockLabel} is missing a "type". Expected one of ${FIELD_TYPE_LIST}.`,
        });
      } else if (!FIELD_TYPES.includes(fieldTypeValue)) {
        issues.push({
          severity: "error",
          code: "unknown_field_type",
          path: ["blocks", blockKey, fieldName ?? index, "type"],
          entity: blockEntity,
          // `JSON.stringify` so `123` and `"123"` read as different mistakes.
          message: `${fieldLabel} in ${blockLabel} has unknown type ${JSON.stringify(fieldTypeValue)}. Expected one of ${FIELD_TYPE_LIST}.`,
        });
      }

      for (const layoutRequiredKey of requiredLayoutFieldKeys(field)) {
        issues.push({
          // A conditional `required` blocks publishing only in some spaces, and a schema doesn't say which.
          severity: layoutRequiredKey === "required" ? "error" : "warning",
          code: "required_layout_field",
          path: ["blocks", blockKey, fieldName ?? index, layoutRequiredKey],
          entity: blockEntity,
          message:
            layoutRequiredKey === "required"
              ? `${fieldLabel} in ${blockLabel} is a "${field.type}" field marked "required". Layout fields hold no value, so publishing a story that uses this block fails. Remove "required".`
              : `${fieldLabel} in ${blockLabel} is a "${field.type}" field required by a condition. Layout fields hold no value, so publishing can fail once the condition matches. Set the condition to not required.`,
        });
      }

      const datasource = field.datasource;
      if (typeof datasource === "string" && !datasourceSlugs.has(datasource)) {
        issues.push({
          severity: "error",
          code: "unresolved_datasource",
          path: ["blocks", blockKey, fieldName ?? index, "datasource"],
          entity: blockEntity,
          message: `Field "${fieldName}" references unknown datasource "${datasource}".`,
        });
      }

      const fieldType = field.field_type;
      if (
        field.type === "custom" &&
        typeof fieldType === "string" &&
        !fieldPluginTypes.has(fieldType)
      ) {
        issues.push({
          severity: "error",
          code: "unresolved_field_plugin",
          path: ["blocks", blockKey, fieldName ?? index, "field_type"],
          entity: blockEntity,
          message: `Field "${fieldName}" references unregistered field plugin "${fieldType}".`,
        });
      }
    }
  }

  return { ok: issues.every((issue) => issue.severity !== "error"), issues };
}
