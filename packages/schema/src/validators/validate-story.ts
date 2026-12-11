import { z } from "zod";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { isLayoutFieldType } from "../field-types";
import type { SchemaBlockLike, SchemaFieldLike, SchemaLike } from "./shapes";
import type { ValidationIssue, ValidationResult } from "./types";
import {
  zAssetFieldValue,
  zMultilinkFieldValue,
  zRichTextFieldValue,
  zTableFieldValue,
} from "./internal-schemas";
import { resolveConditionalRequirement } from "./conditional-requirement";
import { isRecord, toValues } from "./shapes";
import { slugifyFolderPath } from "../utils/slugify-folder-path";

/** Field-content keys that are not user-defined fields. */
const RESERVED_KEYS = new Set(["_uid", "component", "_editable"]);

/** Separator the CMS puts between a field name and a locale for field-level translations. */
const I18N_SEPARATOR = "__i18n__";

/**
 * Strips the field-level translation suffix from a content key, e.g.
 * `headline__i18n__de` → `headline`. Field-level translations are stored as
 * siblings of the default value and belong to the same field definition, so the
 * suffix has to come off before the key is looked up in the block's fields.
 */
function baseFieldName(key: string): string {
  const index = key.indexOf(I18N_SEPARATOR);
  return index === -1 ? key : key.slice(0, index);
}

/**
 * Human descriptions of the accepted wire shape per field type, used when the
 * underlying validator can only report that the value as a whole is wrong (see
 * {@link formatValidatorMessage}).
 */
const EXPECTED_SHAPE = {
  asset: 'expected an asset object: { fieldtype: "asset", id, alt, filename }',
  multilink:
    'expected a link object: { fieldtype: "multilink", linktype: "story" | "url" | "email" | "asset", id, url, cached_url }',
  richtext: 'expected a richtext document: { type: "doc", content: [...] }',
  table: 'expected a table object: { fieldtype: "table", thead: [...], tbody: [...] }',
} as const;

const zRegisteredPluginMetadata = z.object({ _uid: z.optional(z.string()) });

/**
 * Whether a content value counts as "no value". Mirrors the backend's required
 * check, which is `field_value.blank?`, and `''.blank?` is true. Applied
 * uniformly so one representation of unset cannot read as a type error on one
 * field type and as unset on another.
 */
function isUnset(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

/**
 * The rest of the backend's `blank?` check: `false`, whitespace-only strings,
 * and empty arrays and objects. Only custom fields apply it, because a plugin
 * value can be any of these, while other field types have their own wire forms.
 */
function isBlank(value: unknown): boolean {
  if (isUnset(value) || value === false) {
    return true;
  }
  if (typeof value === "string") {
    return value.trim() === "";
  }
  if (Array.isArray(value)) {
    return value.length === 0;
  }
  return isRecord(value) && Object.keys(value).length === 0;
}

function isMissingRequiredValue(field: SchemaFieldLike, value: unknown): boolean {
  return field.type === "custom" ? isBlank(value) : isUnset(value);
}

/** Whether a field must hold a value, given the sibling values its conditional settings read. */
function isRequired(field: SchemaFieldLike, content: Record<string, unknown>): boolean {
  const requirement = resolveConditionalRequirement(field, content);
  return requirement === "unchanged" ? Boolean(field.required) : requirement === "required";
}

/** The keys a custom field's `required_fields` names. A blank entry names no key. */
function pluginRequiredKeys(field: SchemaFieldLike): string[] {
  if (field.type !== "custom" || typeof field.required_fields !== "string") {
    return [];
  }
  return field.required_fields
    .split(",")
    .map((key) => key.trim())
    .filter((key) => key !== "");
}

/**
 * Reports each `required_fields` key a custom field's value leaves blank. An
 * unset or non-object value leaves every key blank, so the keys are required
 * even when the field itself is not. Hiding the field does not lift them
 * either: publishing still rejects the story.
 *
 * Issues reported from `issueCountBefore` on come from the same value's plugin
 * validator. A key one of them already covers, at the key or above it, is not
 * reported again.
 */
function checkPluginRequiredKeys(
  field: SchemaFieldLike,
  value: unknown,
  valuePath: (string | number)[],
  blockName: string,
  entity: string,
  issues: ValidationIssue[],
  issueCountBefore: number,
): void {
  const valueIssuePaths = issues.slice(issueCountBefore).map((issue) => pathKey(issue.path));
  const valueKey = String(valuePath.at(-1));
  for (const key of pluginRequiredKeys(field)) {
    if (!isBlank(isRecord(value) ? value[key] : undefined)) {
      continue;
    }
    const keyPath = [...valuePath, key];
    const keyPathKey = pathKey(keyPath);
    if (
      valueIssuePaths.some(
        (issuePath) => keyPathKey === issuePath || keyPathKey.startsWith(`${issuePath}\u0000`),
      )
    ) {
      continue;
    }
    issues.push({
      severity: "error",
      code: "missing_required_field",
      path: keyPath,
      entity,
      message: `Missing required field "${valueKey}.${key}" on component "${blockName}".`,
    });
  }
}

/** Capitalizes and gives the text exactly one trailing period. */
function asSentence(text: string): string {
  const capitalized = text.charAt(0).toUpperCase() + text.slice(1);
  return /[.!?]$/.test(capitalized) ? capitalized : `${capitalized}.`;
}

/** Validator messages that name nothing at all, and so are worth rewording. */
const UNINFORMATIVE_MESSAGES = new Set(["Invalid input."]);

/**
 * Said in place of a validator message that names nothing. Deliberately does not
 * borrow the field's expected shape: at a nested path that shape describes the
 * wrong thing (a richtext *node* is not a richtext *document*), so it would trade
 * a vague message for a misleading one.
 */
const VAGUE_MESSAGE = "Value does not match any shape this field accepts.";

/**
 * Maps a vague issue to where it sits, so {@link dropSubsumedIssues} can tell
 * whether anything else explains it. `path` is the issue's own path; `valueDepth`
 * is the depth of the field value it came from, which the scoping must never
 * reach above. Keyed weakly: every issue object is created once, for one call.
 */
const vagueIssueScopes = new WeakMap<
  ValidationIssue,
  {
    path: (string | number)[];
    valueDepth: number;
  }
>();

/**
 * Rewrites a validator's own message into the style the hand-written messages use.
 *
 * A validator says the least when the value as a whole fails (`atRoot`): Zod
 * reports a bare `Invalid input` for a failed union, every member having
 * mismatched so it can name none of them, which tells the reader nothing about
 * what a multilink or richtext value should look like. `expected` describes the
 * accepted shape and stands in for those.
 *
 * Deeper down, a message that names a key is kept verbatim, but one that names
 * nothing is reworded: `Invalid input.` gives a reader nothing to act on.
 */
function formatValidatorMessage(
  message: string,
  expected: string | undefined,
  atRoot: boolean,
): { message: string; vague: boolean } {
  const formatted = asSentence(message.trim());
  if (expected !== undefined && atRoot) {
    return { message: asSentence(expected), vague: false };
  }
  if (UNINFORMATIVE_MESSAGES.has(formatted)) {
    return { message: VAGUE_MESSAGE, vague: true };
  }
  return { message: formatted, vague: false };
}

/**
 * Joins a path into a comparable string. The separator is a NUL byte, which no
 * content key can contain, so a prefix match can only ever land on a whole
 * segment boundary.
 */
function pathKey(path: (string | number)[]): string {
  return path.join("\u0000");
}

/**
 * Drops vague issues that something else in the same field value already
 * explains.
 *
 * A malformed richtext blok reports twice: once as the vague failure the node's
 * union produces, once as the `unknown_component` the blok walk finds underneath
 * it, and only the second tells the reader what to fix. An empty asset object
 * likewise reports one vague issue per key that carries no message of its own,
 * alongside the keys that do name what is wrong.
 *
 * Scoped to the vague issue's own path, so a clear issue somewhere else never
 * suppresses it. Widened by one segment when the vague issue sits on an object
 * key, because a key carrying no message of its own says nothing next to a named
 * problem on the same object — the two describe one broken value. An array index
 * is never widened: elements are independent, so a malformed richtext node must
 * not be silenced by an unrelated node beside it. The widening also never reaches
 * above the field value itself, so a vague issue on one field survives a clear
 * issue on another.
 *
 * A vague issue that nothing else explains is always kept: a value is never
 * rejected silently.
 */
function dropSubsumedIssues(issues: ValidationIssue[]): ValidationIssue[] {
  const explanatoryPaths = issues
    .filter((issue) => !vagueIssueScopes.has(issue))
    .map((issue) => pathKey(issue.path));
  const hasIssueUnder = (path: (string | number)[]): boolean => {
    const prefix = `${pathKey(path)}\u0000`;
    return explanatoryPaths.some((candidate) => candidate.startsWith(prefix));
  };

  return issues.filter((issue) => {
    const scope = vagueIssueScopes.get(issue);
    if (scope === undefined) {
      return true;
    }
    if (hasIssueUnder(scope.path)) {
      return false;
    }
    const key = scope.path.at(-1);
    const widens = typeof key === "string" && scope.path.length > scope.valueDepth;
    return widens ? !hasIssueUnder(scope.path.slice(0, -1)) : true;
  });
}

/** Standard Schema allows symbol keys, which issue paths cannot hold or join. */
function toIssuePathSegment(segment: PropertyKey | StandardSchemaV1.PathSegment): string | number {
  const key = typeof segment === "object" ? segment.key : segment;
  return typeof key === "symbol" ? String(key) : key;
}

/**
 * Maps a Standard Schema validator to a {@link ValidationIssue} reporter at `path`.
 * `expected` describes the accepted shape and is used when the validator's own
 * message carries no information (see {@link formatValidatorMessage}).
 */
function checkValue(
  schema: StandardSchemaV1,
  value: unknown,
  path: (string | number)[],
  entity: string,
  issues: ValidationIssue[],
  expected?: string,
): void {
  const result = schema["~standard"].validate(value);
  // `validateStory` is synchronous. The internal Zod schemas never return a
  // thenable, but a registered field plugin may ship an async validator — which
  // cannot be awaited here. Surface it as an error instead of silently passing,
  // which would report a false `ok: true`.
  if (result instanceof Promise) {
    issues.push({
      severity: "error",
      code: "async_validator_unsupported",
      path,
      entity,
      message:
        "Field plugin validator is asynchronous; validateStory runs synchronously and cannot await it.",
    });
    return;
  }
  if (result.issues) {
    for (const rawIssue of result.issues) {
      const issuePath = (rawIssue.path ?? []).map(toIssuePathSegment);
      const { message, vague } = formatValidatorMessage(
        rawIssue.message,
        expected,
        issuePath.length === 0,
      );
      const issue: ValidationIssue = {
        severity: "error",
        code: "invalid_value",
        path: [...path, ...issuePath],
        entity,
        message,
      };
      if (vague) {
        vagueIssueScopes.set(issue, { path: issue.path, valueDepth: path.length });
      }
      issues.push(issue);
    }
  }
}

function validateFieldValue(
  field: SchemaFieldLike,
  value: unknown,
  blocksByName: Map<string, SchemaBlockLike>,
  fieldPluginsByType: Map<string, StandardSchemaV1>,
  path: (string | number)[],
  entity: string,
  issues: ValidationIssue[],
): void {
  switch (field.type) {
    case "asset":
      checkValue(zAssetFieldValue, value, path, entity, issues, EXPECTED_SHAPE.asset);
      break;
    case "multiasset":
      if (!Array.isArray(value)) {
        pushTypeIssue(value, "array", path, entity, issues);
        break;
      }
      value.forEach((item, index) =>
        checkValue(zAssetFieldValue, item, [...path, index], entity, issues, EXPECTED_SHAPE.asset),
      );
      checkCount(
        value.length,
        field.minimum_entries,
        field.maximum_entries,
        "asset(s)",
        path,
        entity,
        issues,
      );
      break;
    case "multilink":
      checkValue(zMultilinkFieldValue, value, path, entity, issues, EXPECTED_SHAPE.multilink);
      break;
    case "table":
      checkValue(zTableFieldValue, value, path, entity, issues, EXPECTED_SHAPE.table);
      break;
    case "richtext":
      checkValue(zRichTextFieldValue, value, path, entity, issues, EXPECTED_SHAPE.richtext);
      validateRichtextBloks(value, field, blocksByName, fieldPluginsByType, path, entity, issues);
      break;
    case "custom": {
      const validator = field.field_type ? fieldPluginsByType.get(field.field_type) : undefined;
      // Without a registered validator, a plugin value can be any JSON value.
      if (!validator) {
        break;
      }
      if (isRecord(value)) {
        checkValue(zRegisteredPluginMetadata, value, path, entity, issues);
        // Reserved metadata sits alongside the plugin's own keys; strip it so the
        // plugin validator sees only its value. Sibling keys keep issue paths
        // accurate (an issue at ['color'] maps to [...path, 'color']).
        const { _uid, ...pluginValue } = value;
        checkValue(validator, pluginValue, path, entity, issues);
      } else {
        checkValue(validator, value, path, entity, issues);
      }
      break;
    }
    case "bloks":
      if (!Array.isArray(value)) {
        pushTypeIssue(value, "array", path, entity, issues);
        break;
      }
      checkCount(value.length, field.minimum, field.maximum, "block(s)", path, entity, issues);
      value.forEach((item, index) => {
        checkComponentAllowed(field, item, [...path, index], blocksByName, entity, issues);
        validateBlokContent(item, blocksByName, fieldPluginsByType, [...path, index], issues);
      });
      break;
    case "text":
    case "textarea":
    case "markdown":
      if (typeof value !== "string") {
        pushTypeIssue(value, "string", path, entity, issues);
        break;
      }
      checkStringLength(field, value, path, entity, issues);
      break;
    case "option":
      if (typeof value !== "string") {
        pushTypeIssue(value, "string", path, entity, issues);
        break;
      }
      checkDeclaredOption(field, value, path, entity, issues);
      break;
    case "datetime":
    // The legacy `image`/`file`/`link` types predate the asset and link objects
    // and store a bare URL string. There is nothing further to constrain:
    // `add_https` and the crop options shape the editor, not the stored value.
    case "image":
    case "file":
    case "link":
      if (typeof value !== "string") {
        pushTypeIssue(value, "string", path, entity, issues);
      }
      break;
    case "number": {
      if (typeof value !== "string") {
        // The wire form of a number field is a string, so a JSON number is not
        // what the editor writes. Reported as a warning rather than an error: the
        // backend neither coerces nor rejects it, so API-authored and migrated
        // content carries it and still reads fine. It is drift worth surfacing,
        // not a broken value worth failing a build over.
        issues.push({
          severity: "warning",
          code: "invalid_value",
          path,
          entity,
          message: `Expected a numeric string (number fields are stored as strings), received ${describeType(value)}.`,
        });
        break;
      }
      // Mirrors the backend's `\A-?\d*\.?\d*\z`: an optional leading `-`, digits
      // and at most one `.`. Exponential notation is not accepted.
      if (!/^-?(?:\d+(?:\.\d*)?|\.\d*)?$/.test(value)) {
        pushConstraint(`Value "${value}" is not a numeric string.`, path, entity, issues);
        break;
      }
      const numeric = Number(value);
      // `''`, `'-'` and `'.'` satisfy the pattern but carry no value: an unset
      // number field stores `''`. There is nothing to range-check.
      if (value === "" || !Number.isFinite(numeric)) {
        break;
      }
      if (field.min_value != null && numeric < field.min_value) {
        pushConstraint(
          `Value ${value} is below the minimum of ${field.min_value}.`,
          path,
          entity,
          issues,
        );
      }
      if (field.max_value != null && numeric > field.max_value) {
        pushConstraint(
          `Value ${value} exceeds the maximum of ${field.max_value}.`,
          path,
          entity,
          issues,
        );
      }
      if (field.decimals != null && decimalPlaces(value) > field.decimals) {
        pushConstraint(
          `Value ${value} has more than ${field.decimals} decimal place(s).`,
          path,
          entity,
          issues,
        );
      }
      if (
        field.steps != null &&
        field.steps > 0 &&
        !isMultipleOf(numeric, field.steps, field.min_value ?? 0)
      ) {
        const base = field.min_value ?? 0;
        pushConstraint(
          `Value ${value} is not a multiple of the step ${field.steps}${base ? ` (offset from ${base})` : ""}.`,
          path,
          entity,
          issues,
        );
      }
      break;
    }
    case "boolean":
      if (typeof value !== "boolean") {
        pushTypeIssue(value, "boolean", path, entity, issues);
      }
      break;
    case "options":
      if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
        pushTypeIssue(value, "string[]", path, entity, issues);
        break;
      }
      checkCount(
        value.length,
        toCount(field.min_options),
        toCount(field.max_options),
        "option(s)",
        path,
        entity,
        issues,
      );
      value.forEach((item: string, index) =>
        checkDeclaredOption(field, item, [...path, index], entity, issues),
      );
      break;
    case "section":
    case "tab":
    case "group":
      // Unreachable: `validateBlokContent` skips layout fields before it
      // validates values. Listed so the exhaustiveness guard below holds.
      break;
    case "commerce":
      // A commerce integration owns both the schema options and the stored
      // value, and the server exempts the type from content checks, so there is
      // no shape to validate against.
      break;
    default:
      // Exhaustiveness guard: when a new `FieldType` is added, this fails to
      // compile until the field type is handled (or explicitly skipped) above.
      field.type satisfies never;
      break;
  }
}

type RestrictionEntry = string | { folder: string } | { tag: string };

/** Renders a restriction list the way the error message names it. */
const describeRestriction = (entries: readonly RestrictionEntry[]): string =>
  entries
    .map((entry) =>
      typeof entry === "string"
        ? entry
        : "folder" in entry
          ? `folder:${entry.folder}`
          : `tag:${entry.tag}`,
    )
    .join(", ");

/**
 * Whether a block is named by a restriction list: directly, through a folder it
 * sits in, or through a tag it declares. Folder paths are canonicalized to slug
 * space on both sides, so a folder referenced two ways (a `defineFolder` ref vs.
 * a string shorthand with different casing/separators) matches the way the CLI
 * and editor group it, and a folder entry covers its nested folders too,
 * mirroring the editor. Tag names are compared verbatim, which is how the CLI
 * resolves them against the space.
 *
 * A tag entry matches only what the block's own definition declares. Tags
 * applied to a block in the Storyblok UI are invisible here, so content the
 * editor accepts can read as denied; a schema restricting by tag should declare
 * the same tags on its blocks.
 */
function matchesRestriction(
  entries: readonly RestrictionEntry[],
  block: SchemaBlockLike | undefined,
  componentName: string,
): boolean {
  if (entries.includes(componentName)) {
    return true;
  }
  const blockTags = block?.tags;
  if (
    Array.isArray(blockTags) &&
    entries.some(
      (entry) => typeof entry !== "string" && "tag" in entry && blockTags.includes(entry.tag),
    )
  ) {
    return true;
  }
  const blockFolder = block?.folder;
  if (typeof blockFolder !== "string") {
    return false;
  }
  const blockFolderSlug = slugifyFolderPath(blockFolder);
  return entries.some((entry) => {
    if (typeof entry === "string" || !("folder" in entry)) {
      return false;
    }
    const entrySlug = slugifyFolderPath(entry.folder);
    return blockFolderSlug === entrySlug || blockFolderSlug.startsWith(`${entrySlug}/`);
  });
}

/**
 * Enforces a field's `allow`/`deny` lists for one embedded blok. Shared by the
 * `bloks` case and the richtext walk so both apply the same rule:
 * `mapFieldToWire` pushes either list as an editor restriction on *both* field
 * types, so validation must reject the same components the editor would.
 *
 * The editor gives `allow` precedence within a dimension: a non-empty allow list
 * decides on its own and the denylist is never consulted. That is mirrored here,
 * so a field carrying both validates as the allow list alone rather than as the
 * stricter intersection. `defineField` rejects that pair, so only a schema written
 * as plain objects reaches this branch.
 *
 * `itemPath` is the path to the blok item (its index); the reported issue points
 * at that item's `component` key.
 */
function checkComponentAllowed(
  field: SchemaFieldLike,
  item: unknown,
  itemPath: (string | number)[],
  blocksByName: Map<string, SchemaBlockLike>,
  entity: string,
  issues: ValidationIssue[],
): void {
  const allowEntries = field.allow ?? [];
  const denyEntries = field.deny ?? [];
  if (
    (allowEntries.length === 0 && denyEntries.length === 0) ||
    !isRecord(item) ||
    typeof item.component !== "string"
  ) {
    return;
  }
  // A component the schema does not define at all is reported once as
  // `unknown_component` by validateBlokContent. Adding `disallowed_component`
  // for the same node would double-count one mistake and bury the real cause.
  if (!blocksByName.has(item.component)) {
    return;
  }
  const block = blocksByName.get(item.component);

  if (allowEntries.length > 0) {
    if (!matchesRestriction(allowEntries, block, item.component)) {
      issues.push({
        severity: "error",
        code: "disallowed_component",
        path: [...itemPath, "component"],
        entity,
        message: `Component "${item.component}" is not allowed in field "${field.name}"; allowed: ${describeRestriction(allowEntries)}.`,
      });
    }
    return;
  }

  if (matchesRestriction(denyEntries, block, item.component)) {
    issues.push({
      severity: "error",
      code: "disallowed_component",
      path: [...itemPath, "component"],
      entity,
      message: `Component "${item.component}" is denied in field "${field.name}"; denied: ${describeRestriction(denyEntries)}.`,
    });
  }
}

/** `source` values whose options live in the space instead of the schema. */
const REMOTE_OPTION_SOURCES: ReadonlySet<string> = new Set([
  "internal",
  "internal_stories",
  "internal_languages",
  "external",
]);

/**
 * Reports a value that is not among a field's declared options — the drift left
 * behind when an option is renamed or removed from the schema while stories
 * still carry the old value.
 *
 * Only self-sourced fields (no `source`, `''`, or `'self'`) can be checked. A
 * remote `source` resolves its options inside the space (`internal` from a datasource, `internal_stories`
 * from the story tree, `internal_languages` from the space languages, `external`
 * from a remote JSON URL), and a datasource definition deliberately carries no
 * entries — entries are content, not schema — so the accepted values are not
 * knowable here. An empty string is the unset form of an option field, not a
 * value, and a field declaring no options constrains nothing.
 */
function checkDeclaredOption(
  field: SchemaFieldLike,
  value: string,
  path: (string | number)[],
  entity: string,
  issues: ValidationIssue[],
): void {
  if (value === "" || (field.source !== undefined && REMOTE_OPTION_SOURCES.has(field.source))) {
    return;
  }
  const declared = (field.options ?? [])
    .map((option) => option.value)
    .filter(
      (optionValue): optionValue is string => typeof optionValue === "string" && optionValue !== "",
    );
  if (declared.length === 0 || declared.includes(value)) {
    return;
  }
  issues.push({
    severity: "error",
    code: "unknown_option",
    path,
    entity,
    message:
      `Value "${value}" is not one of the options declared for field "${field.name}": ` +
      `${declared.map((optionValue) => `"${optionValue}"`).join(", ")}.`,
  });
}

/** Reports a constraint (bound/length/count) violation as an error issue. */
function pushConstraint(
  message: string,
  path: (string | number)[],
  entity: string,
  issues: ValidationIssue[],
): void {
  issues.push({ severity: "error", code: "constraint_violation", path, entity, message });
}

/** Checks an array length against optional inclusive `min`/`max` bounds. */
function checkCount(
  length: number,
  min: number | undefined,
  max: number | undefined,
  noun: string,
  path: (string | number)[],
  entity: string,
  issues: ValidationIssue[],
): void {
  if (min != null && length < min) {
    pushConstraint(`Expected at least ${min} ${noun}, received ${length}.`, path, entity, issues);
  }
  if (max != null && length > max) {
    pushConstraint(`Expected at most ${max} ${noun}, received ${length}.`, path, entity, issues);
  }
}

/**
 * Reads a numeric field option that the wire may hold as a string. Returns
 * `null` for anything that is not a usable bound, so a blank input (`""`, which
 * is what clearing the field writes) does not become a `0`-length limit.
 */
function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value !== "string" || value.trim() === "") {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Checks a string against optional `max_length`/`maxlength` and `minlength` bounds. */
function checkStringLength(
  field: SchemaFieldLike,
  value: string,
  path: (string | number)[],
  entity: string,
  issues: ValidationIssue[],
): void {
  // `max_length` is `integer | string` on the wire: the schema form persists the
  // number input's raw value. Coerce rather than compare, so a bound of `"60"`
  // is a bound and not a string comparison that happens to work for two digits.
  const max = toFiniteNumber(field.max_length ?? field.maxlength);
  if (max != null && value.length > max) {
    pushConstraint(
      `Text length ${value.length} exceeds the maximum of ${max}.`,
      path,
      entity,
      issues,
    );
  }
  if (field.minlength != null && value.length < field.minlength) {
    pushConstraint(
      `Text length ${value.length} is below the minimum of ${field.minlength}.`,
      path,
      entity,
      issues,
    );
  }
}

/**
 * Counts the fractional digits a numeric string actually carries. Counted off
 * the source text rather than via `Number`, so trailing zeros are preserved
 * (`'9.90'` → 2, where `Number('9.90')` would report 1).
 */
function decimalPlaces(value: string): number {
  const [, fraction] = value.split(".");
  return fraction?.length ?? 0;
}

/** Whether `value` lands on a `step` increment offset from `base`, with float tolerance. */
function isMultipleOf(value: number, step: number, base: number): boolean {
  const ratio = (value - base) / step;
  const tolerance = 1e-9 * Math.max(1, Math.abs(ratio));
  return Math.abs(ratio - Math.round(ratio)) <= tolerance;
}

/** Parses a numeric constraint that may be stored as a string (e.g. `min_options`). Empty/non-numeric → undefined. */
function toCount(value: number | string | undefined): number | undefined {
  if (value == null || value === "") {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** Names a received value's type for a message (`null` is reported as itself). */
function describeType(value: unknown): string {
  return value === null ? "null" : typeof value;
}

/** Reports an invalid field value with a caller-provided message. */
function pushInvalidValue(
  message: string,
  path: (string | number)[],
  entity: string,
  issues: ValidationIssue[],
): void {
  issues.push({ severity: "error", code: "invalid_value", path, entity, message });
}

function pushTypeIssue(
  value: unknown,
  expected: string,
  path: (string | number)[],
  entity: string,
  issues: ValidationIssue[],
): void {
  pushInvalidValue(`Expected ${expected}, received ${describeType(value)}.`, path, entity, issues);
}

/**
 * Walks richtext `content` nodes and validates embedded bloks (`type: 'blok'`).
 * `field` is the owning richtext field: each embedded blok is checked against its
 * `allow` list ({@link checkComponentAllowed}), matching the group/name
 * restriction `mapFieldToWire` pushes for richtext fields.
 */
function validateRichtextBloks(
  value: unknown,
  field: SchemaFieldLike,
  blocksByName: Map<string, SchemaBlockLike>,
  fieldPluginsByType: Map<string, StandardSchemaV1>,
  path: (string | number)[],
  entity: string,
  issues: ValidationIssue[],
): void {
  if (!isRecord(value) || !Array.isArray(value.content)) {
    return;
  }
  value.content.forEach((node, index) => {
    if (!isRecord(node)) {
      return;
    }
    if (node.type === "blok" && isRecord(node.attrs) && Array.isArray(node.attrs.body)) {
      node.attrs.body.forEach((blok, blokIndex) => {
        const blokPath = [...path, "content", index, "attrs", "body", blokIndex];
        checkComponentAllowed(field, blok, blokPath, blocksByName, entity, issues);
        validateBlokContent(blok, blocksByName, fieldPluginsByType, blokPath, issues);
      });
    } else if (Array.isArray(node.content)) {
      // Recurse into nested marks/nodes that may themselves embed bloks.
      validateRichtextBloks(
        node,
        field,
        blocksByName,
        fieldPluginsByType,
        [...path, "content", index],
        entity,
        issues,
      );
    }
  });
}

/** Validates a single blok content object against its component definition. */
function validateBlokContent(
  content: unknown,
  blocksByName: Map<string, SchemaBlockLike>,
  fieldPluginsByType: Map<string, StandardSchemaV1>,
  path: (string | number)[],
  issues: ValidationIssue[],
): void {
  if (!isRecord(content)) {
    issues.push({
      severity: "error",
      code: "invalid_content",
      path,
      entity: "story",
      message: "Expected a block content object.",
    });
    return;
  }

  const component = content.component;
  const block = typeof component === "string" ? blocksByName.get(component) : undefined;
  if (!block) {
    issues.push({
      severity: "error",
      code: "unknown_component",
      path: [...path, "component"],
      entity: "story",
      message: `Unknown component "${String(component)}".`,
    });
    return;
  }

  const entity = `block:${block.name}`;
  const fields = block.fields ?? [];
  const fieldsByName = new Map(fields.map((field) => [field.name, field]));

  // Translated keys are grouped under the field they belong to so the value loop
  // below can check each locale against the same field definition.
  const translatedKeysByField = new Map<string, string[]>();

  for (const key of Object.keys(content)) {
    if (RESERVED_KEYS.has(key)) {
      continue;
    }
    const fieldName = baseFieldName(key);
    const field = fieldsByName.get(fieldName);
    if (field && isLayoutFieldType(field.type)) {
      if (!isUnset(content[key])) {
        issues.push({
          severity: "warning",
          code: "layout_field_value",
          path: [...path, key],
          entity,
          message: `Field "${key}" on component "${block.name}" only arranges other fields in the editor and holds no value. Remove "${key}" from the content.`,
        });
      }
      continue;
    }
    if (!field) {
      issues.push({
        severity: "warning",
        code: "unknown_field",
        path: [...path, key],
        entity,
        message: `Unknown field "${key}" on component "${block.name}".`,
      });
      continue;
    }
    if (key !== fieldName) {
      const translated = translatedKeysByField.get(fieldName);
      if (translated) {
        translated.push(key);
      } else {
        translatedKeysByField.set(fieldName, [key]);
      }
    }
  }

  for (const field of fields) {
    // Layout fields hold no value, so there is nothing to require or validate.
    // A value stored under their key is reported by the key loop above.
    if (isLayoutFieldType(field.type)) {
      continue;
    }
    const value = content[field.name];
    // The backend's required check is `field_value.blank?`, and `''.blank?` is
    // true, so an empty string is unset rather than a value. That matters most
    // for `number`, whose unset wire form *is* `''` — the value branch below
    // legitimately skips it, leaving the required check as the only diagnostic.
    if (isRequired(field, content) && isMissingRequiredValue(field, value)) {
      issues.push({
        severity: "error",
        code: "missing_required_field",
        path: [...path, field.name],
        entity,
        message: `Missing required field "${field.name}" on component "${block.name}".`,
      });
    } else {
      const issueCountBefore = issues.length;
      // `''` counts as unset for every field type, matching the required check
      // above. Validating it as a value instead made the same content both unset
      // and wrongly typed depending on the field: `''` passed for `number` and
      // `datetime`, whose unset wire form it is, and failed for `boolean`, `asset`,
      // and `multilink`. Nothing is lost by skipping it, since an empty string
      // carries no value to be wrong about.
      if (!isUnset(value)) {
        validateFieldValue(
          field,
          value,
          blocksByName,
          fieldPluginsByType,
          [...path, field.name],
          entity,
          issues,
        );
      }
      checkPluginRequiredKeys(
        field,
        value,
        [...path, field.name],
        block.name,
        entity,
        issues,
        issueCountBefore,
      );
    }

    // A translated value is the same field in another locale, so it is held to
    // the same value rules. `required` stays scoped to the default value: a
    // locale nobody has translated yet is normal, not a missing value.
    for (const key of translatedKeysByField.get(field.name) ?? []) {
      const translatedValue = content[key];
      if (isUnset(translatedValue)) {
        continue;
      }
      const issueCountBefore = issues.length;
      validateFieldValue(
        field,
        translatedValue,
        blocksByName,
        fieldPluginsByType,
        [...path, key],
        entity,
        issues,
      );
      checkPluginRequiredKeys(
        field,
        translatedValue,
        [...path, key],
        block.name,
        entity,
        issues,
        issueCountBefore,
      );
    }
  }
}

/**
 * Validates a story's content against a schema without throwing. Reports unknown
 * components (error), unknown fields (warning), missing required fields (error),
 * invalid field-value shapes (error), and values outside a field's declared
 * options (error), recursing into nested `bloks` and richtext-embedded bloks.
 *
 * Field-level translations (`headline__i18n__de`) are validated against the
 * field they belong to, so a translated value is held to the same rules as the
 * default one and is not mistaken for an unknown field.
 *
 * A field is required when its `required` flag or a matching conditional
 * setting (`requiredWhen`) says so, evaluated against its sibling values the way
 * the editor does. A custom field's `required_fields` keys must not be blank in
 * its value.
 *
 * @example
 * const result = validateStory(story, { blocks: { page, hero } });
 */
export function validateStory(story: unknown, schema: SchemaLike): ValidationResult {
  const issues: ValidationIssue[] = [];
  const blocksByName = new Map(toValues(schema.blocks).map((block) => [block.name, block]));
  const fieldPluginsByType = new Map(
    toValues(schema.fieldPlugins).map((plugin) => [plugin.fieldType, plugin.value]),
  );
  const content = isRecord(story) ? story.content : undefined;
  validateBlokContent(content, blocksByName, fieldPluginsByType, ["content"], issues);
  // One mistake should read as one issue. Suppression happens here, over the
  // whole story, because the specific issue often comes from a different walk
  // than the vague one it explains.
  const reported = dropSubsumedIssues(issues);
  return { ok: reported.every((issue) => issue.severity !== "error"), issues: reported };
}
