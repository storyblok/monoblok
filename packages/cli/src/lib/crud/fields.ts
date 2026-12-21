// Field-level writes: `--set`, `--unset`, `--data` and input lines, checked
// against a resource's generated field descriptor and composed into the body of
// one request.

import { isRecord } from "../../utils/object";
import { isSidecarKey } from "../pipe/contract";
import { CrudError, usageError } from "./errors";

export type FieldType = "string" | "boolean" | "number" | "string[]" | "json";

/** The type of a value inside a `json` field: also a number written as a string. */
export type PathType = FieldType | "numeric string";

export type FieldDescriptor = {
  readonly type: FieldType;
  readonly required: boolean;
  readonly nullable: boolean;
};

/** The shape `generate:openapi` emits per resource into `src/generated/mapi/resource-fields.gen.ts`. */
export type ResourceFields = {
  readonly writable: Readonly<Record<string, FieldDescriptor>>;
  readonly readOnly: readonly string[];
};

export type Payload = Record<string, unknown>;

/** A `--set` or `--unset` of a path inside a `json` field, such as `content.body.0.title`. */
export type PathAssignment = {
  /** The whole path, as given. */
  name: string;
  field: string;
  path: readonly string[];
  /** The `--set` value, typed once the record shows what the path holds. Unset for `--unset`. */
  value?: string;
};

/** What the flags ask for, parsed once per run and applied to every record. */
export type FlagPatch = {
  /** `--data`, applied as a JSON Merge Patch. */
  data?: Payload;
  /** `--set` and `--unset`, each replacing its field. */
  assignments: Payload;
  /** `--set` and `--unset` of paths, applied after `assignments`; see {@link applyPaths}. */
  paths: readonly PathAssignment[];
};

const SET_SYNTAX = "<field>=<value>";

/** `fields` with `field` read-only. */
export function withReadOnly(fields: ResourceFields, field: string): ResourceFields {
  return {
    writable: Object.fromEntries(
      Object.entries(fields.writable).filter(([name]) => name !== field),
    ),
    readOnly: [...fields.readOnly, field],
  };
}

/** Own keys only: `toString` or `__proto__` must not pass as fields. */
function writableField(fields: ResourceFields, field: string): FieldDescriptor | undefined {
  return Object.hasOwn(fields.writable, field) ? fields.writable[field] : undefined;
}

function assertWritable(fields: ResourceFields, field: string, flag: string): FieldDescriptor {
  const descriptor = writableField(fields, field);
  if (descriptor) {
    return descriptor;
  }
  const valid = Object.keys(fields.writable).join(", ");
  if (fields.readOnly.includes(field)) {
    throw usageError(`${flag}: "${field}" is read-only. Writable fields: ${valid}.`);
  }
  throw unknownFieldError(flag, `Writable fields: ${valid}.`);
}

/** Never repeats the name: an unknown name may be a misplaced secret. */
function unknownFieldError(flag: string, hint: string) {
  return usageError(`${flag}: unknown field. ${hint}`);
}

function clearableFields(fields: ResourceFields): string {
  const nullable = Object.entries(fields.writable)
    .filter(([, descriptor]) => descriptor.nullable)
    .map(([name]) => name);
  return nullable.length > 0
    ? `Fields that can be cleared: ${nullable.join(", ")}.`
    : "No field can be cleared.";
}

function assertNullable(fields: ResourceFields, field: string, flag: string): void {
  if (writableField(fields, field)?.nullable) {
    return;
  }
  throw usageError(`${flag}: "${field}" cannot be cleared. ${clearableFields(fields)}`);
}

/** A decimal number, as the Visual Editor stores one in a string: `10`, `-0.5`, `.5`. */
const NUMERIC = /^-?(\d+(\.\d*)?|\.\d+)$/;

/** Coerces a `--set` value. Errors never repeat the value. */
function coerce(field: string, type: PathType, value: string): unknown {
  switch (type) {
    case "string":
      return value;
    case "boolean":
      if (value === "true" || value === "false") {
        return value === "true";
      }
      throw usageError(`--set: "${field}" takes true or false.`);
    case "number": {
      const number = Number(value);
      if (value.trim() === "" || !Number.isFinite(number)) {
        throw usageError(`--set: "${field}" takes a number.`);
      }
      return number;
    }
    case "numeric string":
      if (!NUMERIC.test(value)) {
        throw usageError(`--set: "${field}" takes a decimal number, such as 10 or -0.5.`);
      }
      return value;
    case "string[]":
      return value
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item !== "");
    case "json":
      try {
        return JSON.parse(value);
      } catch {
        throw usageError(`--set: "${field}" takes JSON.`);
      }
  }
}

function parseData(fields: ResourceFields, raw: string): Payload {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw usageError("--data is not valid JSON.");
  }
  if (!isRecord(data)) {
    throw usageError("--data takes a JSON object.");
  }
  for (const [field, value] of Object.entries(data)) {
    const descriptor = assertWritable(fields, field, "--data");
    if (value === null) {
      assertNullable(fields, field, "--data");
    } else if (!holdsType(descriptor.type, value)) {
      throw usageError(`--data: "${field}" takes ${TYPE_NAMES[descriptor.type]}.`);
    }
  }
  return data;
}

// Writing them would change an object's prototype, not one of its fields.
const RESERVED_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * `content.body.0.title` as a path into the `json` field `content`, or
 * `undefined` for a top-level field.
 */
function parsePath(
  fields: ResourceFields,
  name: string,
  flag: string,
): Omit<PathAssignment, "value"> | undefined {
  const [field, ...path] = name.split(".");
  if (path.length === 0) {
    return undefined;
  }
  const descriptor = assertWritable(fields, field, flag);
  if (descriptor.type !== "json") {
    throw usageError(`${flag}: "${field}" is not a JSON field, so it takes no path.`);
  }
  if (path.includes("")) {
    throw usageError(`${flag}: "${name}" has an empty segment.`);
  }
  const reserved = path.find((segment) => RESERVED_SEGMENTS.has(segment));
  if (reserved) {
    throw usageError(`${flag}: "${name}" names "${reserved}", which no field can be.`);
  }
  return { name, field, path };
}

/** Parses the payload flags of one run. Throws a usage error (exit 2) on any mistake. */
export function parseFlagPatch(
  fields: ResourceFields,
  flags: { set: readonly string[]; unset: readonly string[]; data?: string },
): FlagPatch {
  const assignments: Payload = {};
  const paths: PathAssignment[] = [];
  // A second value would silently replace the first, even for a list field.
  const assertOnce = (field: string): void => {
    if (Object.hasOwn(assignments, field) || paths.some((path) => path.name === field)) {
      throw usageError(`"${field}" is given more than once.`);
    }
  };
  for (const assignment of flags.set) {
    const separator = assignment.indexOf("=");
    if (separator <= 0) {
      throw usageError(`--set takes ${SET_SYNTAX}.`);
    }
    const field = assignment.slice(0, separator);
    const path = parsePath(fields, field, "--set");
    assertOnce(field);
    if (path) {
      paths.push({ ...path, value: assignment.slice(separator + 1) });
      continue;
    }
    const descriptor = assertWritable(fields, field, "--set");
    assignments[field] = coerce(field, descriptor.type, assignment.slice(separator + 1));
  }
  for (const field of flags.unset) {
    const path = parsePath(fields, field, "--unset");
    if (path) {
      assertOnce(field);
      paths.push(path);
      continue;
    }
    if (!writableField(fields, field) && !fields.readOnly.includes(field)) {
      throw unknownFieldError("--unset", clearableFields(fields));
    }
    assertWritable(fields, field, "--unset");
    assertNullable(fields, field, "--unset");
    assertOnce(field);
    assignments[field] = null;
  }
  // Which would win depends on the order: the call is ambiguous.
  const whole = paths.find((path) => Object.hasOwn(assignments, path.field));
  if (whole) {
    throw usageError(`"${whole.field}" is given both whole and as the path "${whole.name}".`);
  }
  // Under a removed path, a path names nothing.
  for (const removed of paths.filter((path) => path.value === undefined)) {
    const inside = paths.find((path) => path.name.startsWith(`${removed.name}.`));
    if (inside) {
      throw usageError(`"${inside.name}" is inside "${removed.name}", which --unset removes.`);
    }
  }
  return {
    data: flags.data === undefined ? undefined : parseData(fields, flags.data),
    assignments,
    paths,
  };
}

const isContainer = (value: unknown): value is Payload | unknown[] =>
  typeof value === "object" && value !== null;

/** The array index a segment names, if it is one. */
function indexIn(container: Payload | unknown[], segment: string): number | undefined {
  if (!Array.isArray(container)) {
    return undefined;
  }
  const index = Number(segment);
  // No leading zeros: `0` and `00` would be two names for one element.
  return /^(0|[1-9]\d*)$/.test(segment) && index < container.length ? index : undefined;
}

/**
 * Applies `--set` and `--unset` paths to a composed record. Every path names a
 * place in the record as it is before any of them applies, so removals from one
 * array don't shift each other. The value of a `--set` path gets the type
 * `typeAt` gives for it once every path applied, so a later path that changes
 * a block's `component` types the fields set before it. Without a type, a
 * path that holds an object or an array takes JSON, and any other a string.
 * A path the record does not have
 * fails the record: every segment but the last must exist, and in an array,
 * the last one too.
 */
export async function applyPaths(
  payload: Payload,
  paths: readonly PathAssignment[],
  typeAt: (parent: unknown, key: string) => Promise<PathType | undefined> = async () => undefined,
): Promise<Payload> {
  if (paths.length === 0) {
    return payload;
  }
  const composed = { ...payload };
  // Copied once per field: the server's record must stay as it was fetched, to diff against.
  for (const field of new Set(paths.map((path) => path.field))) {
    composed[field] = structuredClone(composed[field]);
  }
  const removals: { parent: Payload | unknown[]; key: string }[] = [];
  const sets: { parent: Payload | unknown[]; key: string; name: string; value: string }[] = [];
  const typeOf = async (parent: Payload | unknown[], key: string): Promise<PathType> =>
    (await typeAt(parent, key)) ??
    (isContainer(Array.isArray(parent) ? parent[Number(key)] : parent[key]) ? "json" : "string");
  const assign = (parent: Payload | unknown[], key: string, typed: unknown) => {
    if (Array.isArray(parent)) {
      parent[Number(key)] = typed;
    } else {
      parent[key] = typed;
    }
  };
  for (const { name, field, path, value } of paths) {
    const flag = value === undefined ? "--unset" : "--set";
    const missing = () => new CrudError(`${flag}: the record has no "${name}".`);
    let parent: unknown = composed[field];
    for (const segment of path.slice(0, -1)) {
      if (!isContainer(parent)) {
        throw missing();
      }
      parent = Array.isArray(parent)
        ? parent[indexIn(parent, segment) ?? parent.length]
        : Object.hasOwn(parent, segment)
          ? parent[segment]
          : undefined;
    }
    const key = path[path.length - 1];
    if (!isContainer(parent) || (Array.isArray(parent) && indexIn(parent, key) === undefined)) {
      throw missing();
    }
    if (value === undefined) {
      removals.push({ parent, key });
      continue;
    }
    const type = await typeOf(parent, key);
    // Typed now for the paths inside it, and again below, once the block is final.
    let typed: unknown = value;
    try {
      typed = coerce(name, type, value);
    } catch {
      // A later `component` path may give the field another type.
    }
    assign(parent, key, typed);
    sets.push({ parent, key, name, value });
  }
  for (const { parent, key, name, value } of sets) {
    const type = await typeOf(parent, key);
    const current = Array.isArray(parent) ? parent[Number(key)] : parent[key];
    // A JSON value stays as it is: a later path may have changed something inside it.
    if (type !== "json" || typeof current === "string") {
      assign(parent, key, coerce(name, type, value));
    }
  }
  // The highest index first, so a removal never moves an element another one names.
  const indexOf = ({ parent, key }: (typeof removals)[number]) =>
    Array.isArray(parent) ? Number(key) : -1;
  removals.sort((a, b) => indexOf(b) - indexOf(a));
  for (const { parent, key } of removals) {
    if (Array.isArray(parent)) {
      parent.splice(Number(key), 1);
    } else {
      delete parent[key];
    }
  }
  return composed;
}

/** RFC 7386: `null` removes a key, objects merge, anything else replaces. */
export function mergePatch(target: unknown, patch: unknown): unknown {
  if (!isRecord(patch)) {
    return patch;
  }
  const result: Payload = isRecord(target) ? { ...target } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete result[key];
    } else {
      result[key] = mergePatch(result[key], value);
    }
  }
  return result;
}

/**
 * The writable fields of an input line. Read-only, sidecar and unknown keys
 * are dropped, so a field the API adds later does not break the pipe; a typo
 * is dropped too (ADR-0035).
 */
export function pickWritable(fields: ResourceFields, line: Payload | undefined): Payload {
  const writable: Payload = {};
  for (const [key, value] of Object.entries(line ?? {})) {
    if (!isSidecarKey(key) && writableField(fields, key)) {
      writable[key] = value;
    }
  }
  return writable;
}

const TYPE_NAMES: Record<FieldType, string> = {
  string: "a string",
  boolean: "true or false",
  number: "a number",
  "string[]": "a list of strings",
  json: "JSON",
};

function holdsType(type: FieldType, value: unknown): boolean {
  switch (type) {
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "string":
    case "boolean":
      return typeof value === type;
    case "string[]":
      return Array.isArray(value) && value.every((item) => typeof item === "string");
    case "json":
      return true;
  }
}

type TypeOf<T extends FieldType> = T extends "string"
  ? string
  : T extends "boolean"
    ? boolean
    : T extends "number"
      ? number
      : T extends "string[]"
        ? string[]
        : unknown;

/** The values a field described by `D` holds. */
export type FieldValue<D extends FieldDescriptor> =
  | TypeOf<D["type"]>
  | (D["nullable"] extends true ? null : never);

/** Whether `value` is something the field can hold. */
export function fitsField<D extends FieldDescriptor>(
  descriptor: D,
  value: unknown,
): value is FieldValue<D> {
  return value === null ? descriptor.nullable : holdsType(descriptor.type, value);
}

/**
 * Fails a record whose field cannot be what the API expects. Flags are
 * coerced on parsing, so this catches input lines.
 */
function assertFieldTypes(fields: ResourceFields, payload: Payload, given: Set<string>): void {
  for (const field of given) {
    const descriptor = writableField(fields, field);
    if (descriptor && !fitsField(descriptor, payload[field])) {
      throw new CrudError(`"${field}" takes ${TYPE_NAMES[descriptor.type]}.`);
    }
  }
}

/**
 * The fields a record should have after the write: the server's record
 * (`base`, on update), then the input line, then `--data` as a JSON Merge
 * Patch, then `--set`/`--unset`. A top-level `null` in `--data` clears the
 * field rather than leaving it out: leaving it out would keep the server's
 * value.
 */
export function composePayload(
  fields: ResourceFields,
  line: Payload | undefined,
  patch: FlagPatch,
  base?: Payload,
): Payload {
  const fromLine = pickWritable(fields, line);
  const payload = { ...pickWritable(fields, base), ...fromLine };
  for (const [field, value] of Object.entries(patch.data ?? {})) {
    payload[field] = value === null ? null : mergePatch(payload[field], value);
  }
  const composed = { ...payload, ...patch.assignments };
  const given = new Set([
    ...Object.keys(fromLine),
    ...Object.keys(patch.data ?? {}),
    ...Object.keys(patch.assignments),
  ]);
  assertFieldTypes(fields, composed, given);
  return composed;
}

/** The API rejects these as blank, so a required field holding one is missing. */
function isBlank(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    (typeof value === "string" && value.trim() === "") ||
    (Array.isArray(value) && value.length === 0)
  );
}

/** Required fields the payload lacks or holds blank. */
export function missingRequired(fields: ResourceFields, payload: Payload): string[] {
  return Object.entries(fields.writable)
    .filter(([field, descriptor]) => descriptor.required && isBlank(payload[field]))
    .map(([field]) => field);
}
