import { coercionBetween } from "@storyblok/schema/internal/codegen";

import type { DiffResult, RemoteSchemaData, SchemaData } from "../../types";
import type { DeclaredRename } from "./declared-renames";
import type { BreakingChange, ComponentBreakingChanges, RenameMatch } from "./types";

/** Fields treated as internal Storyblok sentinels — never part of user-defined schema. */
const SENTINEL_FIELDS = new Set(["_uid", "component"]);

/** Classification of field-level changes between remote and local component schemas. */
export interface FieldClassification {
  removed: { field: string; type: string }[];
  added: { field: string; type: string; required: boolean }[];
  typeChanged: { field: string; oldType: string; newType: string }[];
  requiredAdded: { field: string; type: string }[];
  requiredChanged: { field: string; type: string }[];
}

/**
 * Compares two component schema objects field-by-field and classifies changes.
 *
 * @param remoteSchema - The schema fields currently stored on the Storyblok space.
 * @param localSchema - The schema fields defined locally.
 * @returns Classified field changes: removed, added, typeChanged, requiredAdded.
 */
export function classifyFieldChanges(
  remoteSchema: Record<string, { type?: string; required?: boolean }>,
  localSchema: Record<string, { type?: string; required?: boolean }>,
): FieldClassification {
  const removed: FieldClassification["removed"] = [];
  const added: FieldClassification["added"] = [];
  const typeChanged: FieldClassification["typeChanged"] = [];
  const requiredAdded: FieldClassification["requiredAdded"] = [];
  const requiredChanged: FieldClassification["requiredChanged"] = [];

  // Fields in remote but not in local → removed
  for (const [field, remoteField] of Object.entries(remoteSchema)) {
    if (SENTINEL_FIELDS.has(field)) {
      continue;
    }
    if (typeof remoteField.type !== "string") {
      continue;
    }
    if (!(field in localSchema)) {
      removed.push({ field, type: remoteField.type });
    }
  }

  // Fields in local but not in remote → added or requiredAdded
  // Fields in both but with different type → typeChanged
  // Fields in both where required changed from falsy to true → requiredChanged
  for (const [field, localField] of Object.entries(localSchema)) {
    if (SENTINEL_FIELDS.has(field)) {
      continue;
    }
    if (typeof localField.type !== "string") {
      continue;
    }
    if (!(field in remoteSchema)) {
      if (localField.required) {
        requiredAdded.push({ field, type: localField.type });
      } else {
        added.push({ field, type: localField.type, required: false });
      }
    } else {
      const remoteField = remoteSchema[field];
      if (typeof remoteField?.type !== "string") {
        continue;
      }
      if (remoteField.type !== localField.type) {
        typeChanged.push({ field, oldType: remoteField.type, newType: localField.type });
      }
      if (localField.required && !remoteField.required) {
        requiredChanged.push({ field, type: localField.type });
      }
    }
  }

  return { removed, added, typeChanged, requiredAdded, requiredChanged };
}

/** Result of rename detection for a set of removed and added fields. */
export interface RenameDetectionResult {
  renames: RenameMatch[];
  /** A removed field whose content most likely moved into several new fields. */
  splits: { field: string; into: string[] }[];
  unmatchedRemoved: FieldClassification["removed"];
  unmatchedAdded: FieldClassification["added"];
  /** Removed fields that names can't pair with new fields, so none of them is assumed renamed. */
  ambiguous: { removed: string[]; added: string[] }[];
}

/**
 * Computes the length of the longest common substring between two strings.
 *
 * @param a - First string.
 * @param b - Second string.
 * @returns Length of the longest common substring.
 */
function longestCommonSubstring(a: string, b: string): number {
  let maxLen = 0;
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < b.length; j++) {
      let len = 0;
      while (i + len < a.length && j + len < b.length && a[i + len] === b[j + len]) {
        len++;
      }
      if (len > maxLen) {
        maxLen = len;
      }
    }
  }
  return maxLen;
}

/**
 * Computes a name similarity score in [0, 1] using longest common substring
 * divided by the length of the longer string.
 */
function nameSimilarity(a: string, b: string): number {
  const longer = Math.max(a.length, b.length);
  if (longer === 0) {
    return 1;
  }
  return longestCommonSubstring(a, b) / longer;
}

/** The name similarity below which a field is no rename candidate, unless it is the only one. */
const MIN_RENAME_SCORE = 0.3;

/** How close the second-best candidate's name has to come to the best one's for a split. */
const SPLIT_SCORE_RATIO = 0.8;

/**
 * Matches removed and added fields as likely renames using type equality as
 * the primary signal and name similarity as a tiebreaker.
 *
 * When exactly one field is removed and exactly one is added (and they share
 * the same type), the pair is treated as a rename regardless of name
 * similarity — a single 1-for-1 swap is overwhelmingly a rename in practice.
 *
 * @param removed - Fields present in remote but absent in local.
 * @param added - Fields present in local but absent in remote (non-required).
 * @returns Matched rename pairs plus the unmatched remainders.
 */
export function detectRenames(
  removed: FieldClassification["removed"],
  added: FieldClassification["added"],
): RenameDetectionResult {
  const renames: RenameMatch[] = [];
  const splits: RenameDetectionResult["splits"] = [];
  const ambiguous: RenameDetectionResult["ambiguous"] = [];
  const usedRemoved = new Set<string>();
  const usedAdded = new Set<string>();
  const isSinglePair = removed.length === 1 && added.length === 1;

  /** Leaves fields names can't pair unmatched, so no content moves into the wrong field. */
  const markAmbiguous = (removedFields: readonly string[], addedFields: readonly string[]) => {
    const group = { removed: [...new Set(removedFields)], added: [...new Set(addedFields)] };
    ambiguous.push(group);
    for (const field of group.removed) usedRemoved.add(field);
    for (const field of group.added) usedAdded.add(field);
  };

  /** The new fields of the same type that could hold `removedField`, best match first. */
  const candidatesFor = (removedField: FieldClassification["removed"][number]) =>
    added
      .filter(
        (addedField) => addedField.type === removedField.type && !usedAdded.has(addedField.field),
      )
      .map((addedField) => ({
        field: addedField.field,
        score: nameSimilarity(removedField.field, addedField.field),
      }))
      .filter((candidate) => isSinglePair || candidate.score >= MIN_RENAME_SCORE)
      .sort((a, b) => b.score - a.score);

  // Several new fields named about as closely as the best one, such as
  // `full_name` → `given_name` and `family_name`, are more likely a split
  // than a rename of one of them. Unless other removed fields of the same
  // type fit one of them at least as well, as `last_name` does next to
  // `first_name`: names can't tell a split from renames then.
  for (const removedField of removed) {
    if (usedRemoved.has(removedField.field)) continue;
    const ranked = candidatesFor(removedField);
    const comparable = ranked.filter(
      (candidate) => candidate.score >= ranked[0].score * SPLIT_SCORE_RATIO,
    );
    if (comparable.length < 2) continue;
    const fittingAsWell = removed.filter(
      (other) =>
        other !== removedField &&
        other.type === removedField.type &&
        !usedRemoved.has(other.field) &&
        comparable.some(
          (candidate) => nameSimilarity(other.field, candidate.field) >= candidate.score,
        ),
    );
    if (fittingAsWell.length > 0) {
      markAmbiguous(
        [removedField, ...fittingAsWell].map((field) => field.field),
        comparable.map((candidate) => candidate.field),
      );
      continue;
    }
    const into = added
      .map((addedField) => addedField.field)
      .filter((field) => comparable.some((candidate) => candidate.field === field));
    splits.push({ field: removedField.field, into });
    usedRemoved.add(removedField.field);
    for (const candidate of comparable) usedAdded.add(candidate.field);
  }

  // Pair the closest names across all fields first, so the order of the
  // fields doesn't decide a rename. Two pairings of the same fields that fit
  // equally well are another case names can't tell apart.
  const pairs = removed
    .filter((removedField) => !usedRemoved.has(removedField.field))
    .flatMap((removedField) =>
      candidatesFor(removedField).map((candidate) => ({ removedField, ...candidate })),
    )
    .sort((a, b) => b.score - a.score);
  for (const pair of pairs) {
    const { removedField, field, score } = pair;
    if (usedRemoved.has(removedField.field) || usedAdded.has(field)) continue;
    const tied = pairs.filter(
      (other) =>
        other !== pair &&
        other.score === score &&
        (other.removedField === removedField || other.field === field) &&
        !usedRemoved.has(other.removedField.field) &&
        !usedAdded.has(other.field),
    );
    if (tied.length > 0) {
      markAmbiguous(
        [pair, ...tied].map((other) => other.removedField.field),
        [pair, ...tied].map((other) => other.field),
      );
      continue;
    }
    renames.push({ oldField: removedField.field, newField: field, fieldType: removedField.type });
    usedRemoved.add(removedField.field);
    usedAdded.add(field);
  }
  const removedOrder = removed.map((removedField) => removedField.field);
  renames.sort((a, b) => removedOrder.indexOf(a.oldField) - removedOrder.indexOf(b.oldField));

  const ambiguousRemoved = new Set(ambiguous.flatMap((group) => group.removed));
  const ambiguousAdded = new Set(ambiguous.flatMap((group) => group.added));
  const unmatchedRemoved = removed.filter(
    (r) => !usedRemoved.has(r.field) || ambiguousRemoved.has(r.field),
  );
  const unmatchedAdded = added.filter(
    (a) => !usedAdded.has(a.field) || ambiguousAdded.has(a.field),
  );

  return { renames, splits, unmatchedRemoved, unmatchedAdded, ambiguous };
}

/** Text, textarea, and markdown all store a string, so switching among them keeps content valid. */
function storesSameValue(oldType: string, newType: string): boolean {
  const coercion = coercionBetween(oldType, newType);
  return coercion !== undefined && coercion.from === coercion.to;
}

const OPTION_FIELD_TYPES = new Set(["option", "options"]);

/** The values a field offers itself, or `undefined` when a datasource or other source supplies them. */
function ownOptionValues(field: Record<string, unknown>): Set<string> | undefined {
  if (!OPTION_FIELD_TYPES.has(String(field.type))) return undefined;
  if (field.source !== undefined && field.source !== "" && field.source !== "self") {
    return undefined;
  }
  const options = Array.isArray(field.options) ? field.options : [];
  return new Set(
    options.flatMap((option: unknown) =>
      typeof option === "object" && option !== null && "value" in option
        ? [String(option.value)]
        : [],
    ),
  );
}

/**
 * Option fields of the same type on both sides whose local options drop values
 * the space offers. A renamed field is compared with the field it renames.
 */
function removedOptionValues(
  remoteSchema: Record<string, Record<string, unknown>>,
  localSchema: Record<string, Record<string, unknown>>,
  renames: readonly RenameMatch[],
): BreakingChange[] {
  const renamedFrom = new Map(renames.map(({ oldField, newField }) => [newField, oldField]));
  return Object.entries(localSchema).flatMap(([field, localField]): BreakingChange[] => {
    const remoteField = remoteSchema[renamedFrom.get(field) ?? field];
    if (!remoteField || remoteField.type !== localField.type) return [];
    const before = ownOptionValues(remoteField);
    const after = ownOptionValues(localField);
    if (!before || !after) return [];
    const values = [...before].filter((value) => !after.has(value));
    return values.length > 0
      ? [{ kind: "options_removed", field, values, multiple: localField.type === "options" }]
      : [];
  });
}

/**
 * Analyzes all updated components for breaking field-level changes.
 * Only processes diffs with action `update` for entity type `component`.
 *
 * @param diffResult - The result of comparing local and remote schemas.
 * @param local - The local schema data.
 * @param remote - The remote schema data fetched from the Storyblok space.
 * @param declared - Field renames `--rename` declared, which detection leaves to `applyDeclaredRenames`.
 * @returns An array of per-component breaking changes (only components with at least one breaking change are included).
 */
export function analyzeBreakingChanges(
  diffResult: DiffResult,
  local: SchemaData,
  remote: RemoteSchemaData,
  declared: ReadonlyMap<string, DeclaredRename> = new Map(),
): ComponentBreakingChanges[] {
  const results: ComponentBreakingChanges[] = [];

  const updatedComponents = diffResult.diffs.filter(
    (d) => d.type === "component" && d.action === "update",
  );

  for (const diff of updatedComponents) {
    const localComp = local.components.find((c) => c.name === diff.name);
    const remoteComp = remote.components.get(diff.name);

    if (!localComp?.schema || !remoteComp?.schema) {
      continue;
    }

    const classification = classifyFieldChanges(remoteComp.schema, localComp.schema);

    const changes: BreakingChange[] = [];

    // Detection pairs only the fields the declared renames leave, so a field
    // one of them claims can't hide another rename.
    const declaredHere = [...declared.values()].filter(({ block }) => block === diff.name);
    const isDeclaredFrom = (field: string) => declaredHere.some((rename) => rename.field === field);
    const isDeclaredTo = (field: string) => declaredHere.some((rename) => rename.to === field);
    for (const removed of classification.removed.filter(({ field }) => isDeclaredFrom(field))) {
      changes.push({ kind: "removed", field: removed.field });
    }

    // Detect renames from removed+added pairs (non-required only — required
    // additions signal developer intent for a new field, not a rename)
    const { renames, splits, unmatchedRemoved, unmatchedAdded, ambiguous } = detectRenames(
      classification.removed.filter(({ field }) => !isDeclaredFrom(field)),
      classification.added.filter(({ field }) => !isDeclaredTo(field)),
    );

    for (const rename of renames) {
      changes.push({ kind: "rename", field: rename.newField, oldField: rename.oldField });
    }
    for (const split of splits) {
      changes.push({ kind: "split", field: split.field, into: split.into });
    }

    // A rename the detection could not pair, or one onto a required field it
    // skips, shows up as a removal plus an addition of the same type.
    const unpairedAdded = [
      ...unmatchedAdded,
      ...classification.requiredAdded.filter(({ field }) => !isDeclaredTo(field)),
    ];
    for (const removed of unmatchedRemoved) {
      const group = ambiguous.find((candidate) => candidate.removed.includes(removed.field));
      if (group) {
        changes.push({
          kind: "removed",
          field: removed.field,
          renameHint: { newFields: group.added, ambiguous: true },
        });
        continue;
      }
      const newFields = unpairedAdded
        .filter((added) => added.type === removed.type)
        .map((added) => added.field);
      changes.push({
        kind: "removed",
        field: removed.field,
        ...(newFields.length > 0 && { renameHint: { newFields } }),
      });
    }

    for (const tc of classification.typeChanged) {
      if (storesSameValue(tc.oldType, tc.newType)) {
        continue;
      }
      changes.push({
        kind: "type_changed",
        field: tc.field,
        oldType: tc.oldType,
        newType: tc.newType,
      });
    }

    for (const ra of classification.requiredAdded) {
      changes.push({ kind: "required_added", field: ra.field, fieldType: ra.type });
    }

    for (const rc of classification.requiredChanged) {
      changes.push({ kind: "required_changed", field: rc.field, fieldType: rc.type });
    }

    changes.push(...removedOptionValues(remoteComp.schema, localComp.schema, renames));

    if (changes.length > 0) {
      results.push({ componentName: diff.name, changes });
    }
  }

  return results;
}
