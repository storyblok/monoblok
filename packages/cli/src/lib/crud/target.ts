import { CrudError } from "./errors";
import type { Noun, ResourceRecord } from "./types";

const ALL_DIGITS = /^\d+$/;

/** The ID an all-digit target names, if it names one; it may still be a name. */
export function targetId(target: string): number | undefined {
  if (!ALL_DIGITS.test(target)) {
    return undefined;
  }
  const id = Number(target);
  return Number.isSafeInteger(id) ? id : undefined;
}

type TargetResource = { nameField?: string; keyField?: string; noun: Noun };

/**
 * Several records share a name: an error that lists them, never a guess.
 * Records with an `id` are listed by ID, to target one of them. Records without
 * one can't be targeted apart, so the person fixes them in the Storyblok app.
 */
export function ambiguousName(
  matches: readonly ResourceRecord[],
  { nameField, keyField, noun }: TargetResource & { nameField: string },
): CrudError {
  const shared = `${matches.length} ${noun.plural} share the ${nameField}.`;
  if (keyField) {
    const entries = matches.map((record) => JSON.stringify(record)).join(", ");
    return new CrudError(`${shared} Remove the duplicates in the Storyblok app: ${entries}.`);
  }
  const ids = matches.map((record) => record.id).join(", ");
  return new CrudError(`${shared} Target one by ID: ${ids}.`);
}

/**
 * The record a `<target>` argument names: an all-digit target is an ID first,
 * anything else (or an ID that matches nothing) a name. `undefined` when the
 * space has none; several records sharing the name is an error.
 */
export function findByTarget<T extends ResourceRecord>(
  target: string,
  records: readonly T[],
  resource: TargetResource,
): T | undefined {
  const { nameField } = resource;
  const id = resource.keyField ? undefined : targetId(target);
  const byId = id === undefined ? undefined : records.find((record) => record.id === id);
  if (byId || !nameField) {
    return byId;
  }
  const byName = records.filter((record) => record[nameField] === target);
  if (byName.length > 1) {
    throw ambiguousName(byName, { ...resource, nameField });
  }
  return byName[0];
}

/**
 * Like {@link findByTarget}, failing when the space has no such record.
 * Errors never repeat the target: it may be a misplaced secret.
 */
export function resolveTarget<T extends ResourceRecord>(
  target: string,
  records: readonly T[],
  resource: TargetResource,
): T {
  const record = findByTarget(target, records, resource);
  if (record) {
    return record;
  }
  throw targetNotFound(resource);
}

type TargetInfo = { nameField?: string; keyField?: string; targetDescription?: string };

/** What a target names, such as "ID or name", or the key field of a record without an `id`. */
export function describeTarget({ nameField, keyField, targetDescription }: TargetInfo): string {
  return targetDescription ?? keyField ?? (nameField ? `ID or ${nameField}` : "ID");
}

/** Names the target only for a resource without secret fields: a target may be a misplaced secret. */
export function targetNotFound(
  resource: TargetInfo & { noun: Noun; secretFields?: readonly string[] },
  target?: string,
): CrudError {
  const named = target !== undefined && resource.secretFields?.length === 0 ? `: "${target}"` : "";
  return new CrudError(
    `No ${resource.noun.singular} matches the given ${describeTarget(resource)}${named}.`,
  );
}
