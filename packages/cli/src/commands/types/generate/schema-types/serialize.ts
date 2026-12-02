import {
  INDENT,
  partitionFieldOptions,
  quoteString,
  resolveFieldRestriction,
  resolveTagRefs,
  sortSchemaByPos,
  toLayoutDslField,
} from "@storyblok/schema/internal/codegen";

import type { Component } from "../../../../types";
import { isRecord } from "../../../../utils/object";

/** Resolution context shared by every block in one generation run. */
export interface SerializeContext {
  /**
   * `component_group_uuid` → folder path, e.g. `'layout/heros'`. Used for both a
   * block's `folder` and a field's `{ folder }` restriction, so the two sides
   * are always spelled the same and `MatchesFolder` narrows reliably.
   */
  folderPathByUuid: Map<string, string>;
  /** Block tag id → tag name, for a block's `tags` and a field's `{ tag }` restriction. */
  tagNameById: Map<string, string>;
  /**
   * Every component name the space returned. Used to drop `allow`/`deny` entries
   * that name a block which no longer exists, see {@link serializeNameEntries}.
   */
  knownBlockNames: Set<string>;
}

/** One component serialized to the type-literal body of its definition type. */
export interface SerializedBlock {
  /** Technical component name, e.g. `'hero'`. */
  componentName: string;
  /** The emitted type literal, from `{` to `}`, without a trailing semicolon. */
  definitionBody: string;
  /** `field_type` values seen on `custom` fields, for unmapped-plugin warnings. */
  customFieldTypes: string[];
}

/**
 * Field types whose restriction lists restrict *blocks*. On a `multilink`,
 * `component_whitelist` holds content type names, and on other field types the
 * key is meaningless, so emitting `allow` there would put a misleading list in a
 * file the user reads.
 */
const BLOCK_RESTRICTED_FIELD_TYPES = new Set(["bloks", "richtext"]);

/**
 * Serializes a list of block names, keeping only names some component answers to.
 *
 * `ApplyAllow` is an `Extract`, so an unmatched name contributes nothing to the
 * union, and a list of only unmatched names would resolve the field to `never[]`,
 * rejecting every value the editor accepts. Storyblok cleans whitelists when a
 * component is deleted, but that job is eventual and never runs for schemas
 * written through the API, so stale names do reach this code.
 */
function serializeNameEntries(list: unknown, knownBlockNames: Set<string>): string[] {
  if (!Array.isArray(list)) {
    return [];
  }
  return list
    .filter((entry): entry is string => typeof entry === "string" && knownBlockNames.has(entry))
    .map((entry) => quoteString(entry));
}

/**
 * Serializes a field's block restriction to `allow`/`deny` type members.
 *
 * Classification is delegated to `resolveFieldRestriction`, the same function
 * `schema init` uses, so both commands agree on which dimension (names, folders,
 * tags) is in force and on when a restriction is disabled. A restriction that
 * cannot be resolved (unknown folder uuid or tag id) emits nothing: an
 * un-narrowed field accepts every nestable block, which is looser than the
 * editor but never rejects content the editor accepts.
 */
function serializeRestriction(fieldData: Record<string, unknown>, context: SerializeContext) {
  if (!BLOCK_RESTRICTED_FIELD_TYPES.has(String(fieldData.type))) {
    return [];
  }

  // Folder refs come back as `RawCode` built from this map's values, so mapping
  // each known uuid to itself yields the uuid, which is then turned into a path.
  const identityByUuid = new Map([...context.folderPathByUuid.keys()].map((uuid) => [uuid, uuid]));
  const restriction = resolveFieldRestriction(fieldData, identityByUuid, context.tagNameById);

  const members: string[] = [];
  const push = (key: "allow" | "deny", entries: string[] | undefined) => {
    if (entries !== undefined && entries.length > 0) {
      members.push(`${key}: [${entries.join(", ")}]`);
    }
  };

  switch (restriction.kind) {
    case "names":
      push("allow", serializeNameEntries(restriction.allow, context.knownBlockNames));
      push("deny", serializeNameEntries(restriction.deny, context.knownBlockNames));
      break;
    case "folders": {
      const toFolder = (ref: { code: string }) =>
        `{ folder: ${quoteString(context.folderPathByUuid.get(ref.code)!)} }`;
      push("allow", restriction.allow?.map(toFolder));
      push("deny", restriction.deny?.map(toFolder));
      break;
    }
    case "tagRefs": {
      const toTag = (ref: { tag: string }) => `{ tag: ${quoteString(ref.tag)} }`;
      push("allow", restriction.allow?.map(toTag));
      push("deny", restriction.deny?.map(toTag));
      break;
    }
    default:
      break;
  }

  return members;
}

/**
 * Serializes one field to a type literal. Only the keys the type-level
 * machinery reads are emitted: `name`, `type`, `required` (when `true`),
 * `allow`/`deny`, `field_type`. Everything else on the wire (`description`,
 * `translatable`, `default_value`, option lists, …) cannot affect the resulting
 * content type, so including it would be pure diff churn.
 */
function serializeField(
  fieldName: string,
  fieldData: Record<string, unknown>,
  context: SerializeContext,
): { code: string; customFieldType?: string } {
  // Layout fields (`tab`, `section`, …) never hold a value; `toLayoutDslField`
  // drops a `required` on them so it cannot surface as a required content key.
  const { field } = toLayoutDslField(fieldData);
  const { known } = partitionFieldOptions(field);

  const members = [`name: ${quoteString(fieldName)}`];
  if (typeof known.type === "string") {
    members.push(`type: ${quoteString(known.type)}`);
  }
  if (known.required === true) {
    members.push("required: true");
  }

  members.push(...serializeRestriction(known, context));

  const customFieldType =
    known.type === "custom" && typeof known.field_type === "string" ? known.field_type : undefined;
  if (customFieldType !== undefined) {
    members.push(`field_type: ${quoteString(customFieldType)}`);
  }

  return {
    code: `{ ${members.join("; ")} }`,
    ...(customFieldType === undefined ? {} : { customFieldType }),
  };
}

/**
 * Serializes a component to its block definition type literal.
 *
 * `name`, `is_root`, `is_nestable`, `folder`, `tags`, and `fields` are what
 * `BlockContent`, `ApplyRestrictions`, and `RootBlock` read, so those stay
 * literal. Nothing else on the component affects the content types, so it is
 * left out rather than churning the diff on every regeneration.
 */
export function serializeBlockDefinition(
  component: Component,
  context: SerializeContext,
): SerializedBlock {
  const lines = ["{"];
  lines.push(`${INDENT}name: ${quoteString(component.name)};`);
  // `@storyblok/schema`'s `Block` requires these, as `defineBlock` results carry
  // them. Without them every `BlockContent`/`withTypes` constraint fails, and
  // under `skipLibCheck` content silently resolves to `never`. Typed rather than
  // literal: they never affect content types, and literals would churn the diff.
  lines.push(`${INDENT}id: number;`);
  lines.push(`${INDENT}created_at: string;`);
  lines.push(`${INDENT}updated_at: string;`);
  lines.push(`${INDENT}is_root: ${component.is_root === true ? "true" : "false"};`);
  lines.push(`${INDENT}is_nestable: ${component.is_nestable === false ? "false" : "true"};`);

  const groupUuid = component.component_group_uuid;
  const folderPath =
    typeof groupUuid === "string" ? context.folderPathByUuid.get(groupUuid) : undefined;
  if (folderPath !== undefined) {
    lines.push(`${INDENT}folder: ${quoteString(folderPath)};`);
  }

  const tags = resolveTagRefs(component.internal_tag_ids, context.tagNameById);
  if (tags !== undefined) {
    lines.push(`${INDENT}tags: [${tags.map((ref) => quoteString(ref.tag)).join(", ")}];`);
  }

  // Non-object entries are dropped before sorting, which needs each `pos`.
  const schema: Record<string, Record<string, unknown>> = {};
  for (const [fieldName, fieldData] of Object.entries(
    isRecord(component.schema) ? component.schema : {},
  )) {
    if (isRecord(fieldData)) {
      schema[fieldName] = fieldData;
    }
  }
  const fields = sortSchemaByPos(schema);

  const customFieldTypes: string[] = [];
  if (fields.length === 0) {
    lines.push(`${INDENT}fields: [];`);
  } else {
    lines.push(`${INDENT}fields: [`);
    for (const [fieldName, fieldData] of fields) {
      const { code, customFieldType } = serializeField(fieldName, fieldData, context);
      if (customFieldType !== undefined && !customFieldTypes.includes(customFieldType)) {
        customFieldTypes.push(customFieldType);
      }
      lines.push(`${INDENT}${INDENT}${code},`);
    }
    lines.push(`${INDENT}];`);
  }

  lines.push("}");

  return { componentName: component.name, definitionBody: lines.join("\n"), customFieldTypes };
}
