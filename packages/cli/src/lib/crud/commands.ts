// Each command is built standalone and attached with `addCommand`, so its error
// output can't leak into other commands (ADR-0035).

import { Command, Option } from "commander";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { isDeepStrictEqual } from "node:util";
import { getMapiClient } from "../../api";
import { session } from "../../session";
import { notLoggedInMessage, sessionCredential } from "../../utils/auth";
import { EXIT_CODE_USAGE_ERROR, isPromptCancellation } from "../../utils/error";
import { getReporter } from "../reporter/reporter";
import { recordTelemetryError } from "../telemetry/run";
import { MalformedInputError, readRecords, streamRecords } from "../pipe/input";
import type { InputRecord, MalformedItem } from "../pipe/input";
import { createResultOutput, deliberateStop, parseLimit, SECRET_CHANGED } from "../pipe";
import type { Diff, ResultLine } from "../pipe";
import {
  getStderrTarget,
  getStdoutTarget,
  getUI,
  page,
  renderBody,
  renderFields,
  sanitize,
} from "../ui";
import { getStdinTarget } from "../ui/stream-target";
import { assertCanConfirm, confirmWrite } from "./confirm";
import { CrudError, reportError, toCrudError, usageError } from "./errors";
import { applyPaths, composePayload, missingRequired, parseFlagPatch } from "./fields";
import type { FieldType, FlagPatch, Payload, ResourceFields } from "./fields";
import {
  RedactedOption,
  redactedData,
  redactedField,
  redactedSet,
  SecretScrubber,
  stripSecrets,
} from "./redact";
import { announce, onceUnlessRejected, runBatch } from "./run";
import type { BatchContext, BatchItem } from "./run";
import {
  ambiguousName,
  describeTarget,
  findByTarget,
  resolveTarget,
  targetId,
  targetNotFound,
} from "./target";
import { addHelpFooter, commandPath, usageHint } from "./help";
import type {
  CrudOperations,
  CrudResource,
  CrudVerb,
  DeletePlan,
  HelpExample,
  ResourceOption,
  ResourceRecord,
  VerbHelp,
} from "./types";

export const STDIN_ARGUMENT = "-";

/** Commands built here, so the program can report their errors the CRUD way. */
const crudCommands = new WeakSet<Command>();

export function isCrudCommand(command: Command): boolean {
  return crudCommands.has(command);
}

const CRUD_VERBS: readonly CrudVerb[] = ["list", "get", "create", "update", "delete"];

/**
 * What a dry run's copy of an updated record holds as `updated_at`: the real
 * write changes it, so a later line read before that write is stale in both.
 */
const DRY_RUN_UPDATED_AT = "changed by an earlier line of this dry run";

/** What a payload flag holds: a redacting value from the command line, or a value from a config file. */
type FlagValue = RedactedOption | string;

export type CommonOptions = {
  space?: string;
  verbose?: boolean;
};

type ListOptions = CommonOptions & { limit?: string };

type PayloadOptions = {
  set?: FlagValue | FlagValue[];
  unset?: FlagValue | FlagValue[];
  /** A list on the command line, so a repeat is caught instead of replacing the first. */
  data?: FlagValue | FlagValue[];
  dryRun?: boolean;
};

type CreateOptions = CommonOptions & PayloadOptions & { ifNotExists?: boolean };

type UpdateOptions = CommonOptions & PayloadOptions & { force?: boolean };

type DeleteOptions = CommonOptions & {
  yes?: boolean;
  force?: boolean;
  dryRun?: boolean;
  ifExists?: boolean;
};

type ResourceInfo = Pick<
  CrudResource,
  "noun" | "fields" | "secretFields" | "nameField" | "keyField" | "resultFields" | "targetKey"
>;

/** What every verb needs once the caller is logged in and has named a space. */
type RunContext<T extends ResourceRecord> = {
  resource: CrudResource<T>;
  spaceId: number;
  operations: CrudOperations<T>;
};

function lookUpOnce<T extends ResourceRecord>(operations: CrudOperations<T>): CrudOperations<T> {
  if (!operations.allowedValues) {
    return operations;
  }
  const lookups = Object.entries(operations.allowedValues).map(
    ([field, lookup]): [string, () => Promise<string[]>] => {
      return [field, onceUnlessRejected(lookup)];
    },
  );
  return { ...operations, allowedValues: Object.fromEntries(lookups) };
}

/** The values of the resource's own flags for `verb`, by attribute name. */
function resourceOptions(
  resource: Pick<CrudResource, "options">,
  verb: CrudVerb,
  options: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    (resource.options?.[verb] ?? []).map(({ flags, description }) => {
      const name = new Option(flags, description).attributeName();
      return [name, options[name]];
    }),
  );
}

/** The space a verb runs against, once the caller is logged in. Exit 2 otherwise. */
export function requireSpace(options: CommonOptions): number {
  const { state } = session();
  if (!state.isLoggedIn || !sessionCredential(state) || !state.region) {
    // Exit 2 like a usage error, but the command's help doesn't fix it.
    throw new CrudError(notLoggedInMessage(), {
      exitCode: EXIT_CODE_USAGE_ERROR,
      notLoggedIn: true,
    });
  }
  if (!options.space) {
    throw usageError("Pass the ID of the space with --space <space>.");
  }
  const spaceId = Number(options.space);
  if (!Number.isInteger(spaceId) || spaceId <= 0) {
    throw usageError("--space takes a numeric space ID.");
  }
  return spaceId;
}

function connect<T extends ResourceRecord>(
  resource: CrudResource<T>,
  options: CommonOptions,
  verb: CrudVerb,
): RunContext<T> {
  const spaceId = requireSpace(options);
  const scope = { spaceId, options: resourceOptions(resource, verb, options) };
  return { resource, spaceId, operations: lookUpOnce(resource.connect(scope)) };
}

export const CANCELED = "Canceled. Nothing was written.";

/**
 * Runs a verb, reporting whatever stops it through the CRUD error path.
 * Ctrl+C at a prompt is the person's answer, not a failure: exit 0, as for
 * every other command.
 */
export function action<Args extends unknown[]>(
  resource: { secretFields: readonly string[] },
  run: (scrubber: SecretScrubber, ...args: Args) => Promise<void>,
) {
  return async (...args: Args) => {
    const scrubber = new SecretScrubber(resource.secretFields);
    try {
      await run(scrubber, ...args);
    } catch (maybeError) {
      if (maybeError instanceof Error && isPromptCancellation(maybeError)) {
        recordTelemetryError(maybeError);
        getUI().info(CANCELED);
        return;
      }
      const command = args.at(-1);
      const isCommand = command instanceof Command;
      const verbose = isCommand && Boolean(optionsOf<CommonOptions>(command).verbose);
      reportError(maybeError, {
        scrubber,
        verbose,
        hint: isCommand ? usageHint(command) : undefined,
      });
      getReporter().finalize(new Error(scrubber.scrubText(toCrudError(maybeError).message)));
    }
  };
}

/** Options as the action sees them, merged with the global ones (`--space` from config). */
export function optionsOf<T>(command: Command): T {
  return command.optsWithGlobals<T & Record<string, unknown>>();
}

/** A config file can give a single value where the command line gives a list. */
function toList<T>(value: T | T[] | undefined): T[] {
  if (value === undefined) {
    return [];
  }
  return Array.isArray(value) ? value : [value];
}

function readFlagPatch(resource: ResourceInfo, options: PayloadOptions): FlagPatch {
  const data = toList(options.data);
  if (data.length > 1) {
    throw usageError("--data is given more than once. Pass one JSON object.");
  }
  // `String()` rather than `.raw`: a value from a config file is a plain string.
  return parseFlagPatch(resource.fields, {
    set: toList(options.set).map(String),
    unset: toList(options.unset).map(String),
    data: data.length === 0 ? undefined : String(data[0]),
  });
}

function hasFlagPatch(options: PayloadOptions): boolean {
  return Boolean(
    toList(options.set).length || toList(options.unset).length || options.data !== undefined,
  );
}

export async function readItems(scrubber: SecretScrubber): Promise<BatchItem<InputRecord>[]> {
  assertStdinIsNotATerminal();
  try {
    const items = await readRecords();
    for (const { value } of items) {
      scrubber.collect(value);
    }
    return items;
  } catch (maybeError) {
    if (maybeError instanceof MalformedInputError) {
      throw usageError(maybeError.message);
    }
    throw maybeError;
  }
}

function assertStdinIsNotATerminal(): void {
  if (getStdinTarget() === "terminal") {
    throw usageError(
      "`-` reads records from stdin, but stdin is a terminal. Pipe records in, or redirect a file with `< records.jsonl`.",
    );
  }
}

/**
 * Records from stdin, each read just before it is handled. A malformed one is passed on, to stop the
 * run there. Closes stdin when the run stops, so a command still writing to it stops too.
 */
async function* streamItems(
  scrubber: SecretScrubber,
): AsyncGenerator<BatchItem<InputRecord> | MalformedItem> {
  try {
    for await (const item of streamRecords()) {
      if (!("error" in item)) {
        scrubber.collect(item.value);
      }
      yield item;
    }
  } finally {
    process.stdin.destroy();
  }
}

/** Stdin is read only with `-` (ADR-0021), so data piped in without it would go unnoticed. */
export function noticeIgnoredStdin(): void {
  const stdin = getStdinTarget();
  if (stdin === "pipe" || stdin === "file") {
    announce("Stdin is ignored: pass `-` to read records from it.");
  }
}

/** Never repeats the argument: it may be a misplaced secret. */
export function assertDashArgument(argument: string | undefined): void {
  if (argument !== undefined && argument !== STDIN_ARGUMENT) {
    throw usageError("Unexpected argument. Pass `-` to read records from stdin.");
  }
}

/** Staleness needs a record read earlier, which only stdin carries. */
function assertForceFitsTarget(force: boolean | undefined, readsStdin: boolean): void {
  if (force && !readsStdin) {
    throw usageError("--force applies to records read from stdin with `-`.");
  }
}

function nameOf(resource: ResourceInfo, record: Record<string, unknown> | undefined): unknown {
  return resource.nameField ? record?.[resource.nameField] : undefined;
}

/** The name an error line can carry: a record's, never a target from the command line, which may be a misplaced secret. */
function errorName(resource: ResourceInfo, record: Record<string, unknown> | undefined) {
  const name = nameOf(resource, record);
  return typeof name === "string" ? name : undefined;
}

/** A piped `"id": null`, as a dry-run create prints it, addresses the record by name. */
function hasId(line: InputRecord): boolean {
  return line.id !== undefined && line.id !== null;
}

function recordId(record: Record<string, unknown> | undefined): number | null {
  return typeof record?.id === "number" ? record.id : null;
}

/**
 * How a result line names its record: by ID and the resource's result fields,
 * by default its name, or by key field for a record without an `id`.
 */
function resultIdentity(
  resource: ResourceInfo,
  id: number | null,
  record: Record<string, unknown> | undefined,
): Partial<ResultLine> {
  if (resource.keyField) {
    return { [resource.keyField]: record?.[resource.keyField] ?? null };
  }
  if (resource.resultFields) {
    const fields = resource.resultFields
      .filter((field) => field !== "id")
      .map((field) => [field, record?.[field] ?? null]);
    return { id, ...Object.fromEntries(fields) };
  }
  return { id, name: nameOf(resource, record) ?? null };
}

function isSecret(resource: ResourceInfo, field: string): boolean {
  return resource.secretFields.some((secret) => secret === field);
}

/**
 * The server record a piped line addresses, by `id`, or by name for a line
 * without one. `undefined` when the space does not have it.
 */
function findForLine<T extends ResourceRecord>(
  resource: CrudResource<T>,
  line: InputRecord,
  records: T[],
): T | undefined {
  if (!resource.keyField && hasId(line)) {
    if (typeof line.id !== "number") {
      throw new CrudError('"id" takes a number.');
    }
    return records.find((record) => record.id === line.id);
  }
  const { nameField } = resource;
  const name = nameOf(resource, line);
  if (nameField && typeof name === "string") {
    const matches = records.filter((record) => record[nameField] === name);
    if (matches.length > 1) {
      throw ambiguousName(matches, { ...resource, nameField });
    }
    return matches[0];
  }
  if (resource.keyField) {
    throw new CrudError(`The record has no ${resource.keyField}.`);
  }
  throw new CrudError(
    nameField ? `The record has neither an ID nor a ${nameField}.` : "The record has no ID.",
  );
}

/**
 * Refuses to write a record whose server copy changed since the line was
 * read: the line still holds the old values of fields someone else changed,
 * and writing them back would undo those changes.
 */
function assertFresh(
  resource: ResourceInfo,
  line: InputRecord | undefined,
  server: ResourceRecord,
  force: boolean,
  staleReason?: string,
): void {
  if (force || line?.updated_at === undefined || line.updated_at === server.updated_at) {
    return;
  }
  if (typeof line.updated_at !== "string" || Number.isNaN(Date.parse(line.updated_at))) {
    throw new CrudError(
      '"updated_at" takes the timestamp the record was read with. Leave it out to skip the staleness check.',
    );
  }
  throw new CrudError(
    staleReason ??
      `The ${resource.noun.singular} changed since this record was read (updated_at ${String(server.updated_at)}, the record has ${String(line.updated_at)}). Pass --force to go ahead anyway.`,
  );
}

const sameValue = (a: unknown, b: unknown) => isDeepStrictEqual(a ?? null, b ?? null);

const DATE_TIME = /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:?\d{2})$/;

/** Whether a write would leave the field as it is: a list in another order, or a time without milliseconds, is the same. */
function sameFieldValue(type: FieldType | undefined, a: unknown, b: unknown): boolean {
  if (type === "string[]" && Array.isArray(a) && Array.isArray(b)) {
    return sameValue([...a].sort(), [...b].sort());
  }
  if (typeof a === "string" && typeof b === "string" && DATE_TIME.test(a) && DATE_TIME.test(b)) {
    return Date.parse(a) === Date.parse(b);
  }
  return sameValue(a, b);
}

function changedFields(fields: ResourceFields, desired: Payload, server: Payload): Payload {
  return Object.fromEntries(
    Object.entries(desired).filter(
      ([field, value]) => !sameFieldValue(fields.writable[field]?.type, value, server[field]),
    ),
  );
}

const isContainer = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** One entry per changed value: inside objects and arrays, by dotted path. */
function diffInto(diff: Diff, path: string, from: unknown, to: unknown): void {
  if (isContainer(from) && isContainer(to) && Array.isArray(from) === Array.isArray(to)) {
    for (const key of new Set([...Object.keys(from), ...Object.keys(to)])) {
      if (!sameValue(from[key], to[key])) {
        diffInto(diff, `${path}.${key}`, from[key], to[key]);
      }
    }
    return;
  }
  diff[path] = { from: from ?? null, to: to ?? null };
}

/** A `json` field, such as a story's `content`, is diffed by path, so a change inside it shows as itself. */
function toDiff(resource: ResourceInfo, changes: Payload, server: Record<string, unknown>): Diff {
  const diff: Diff = {};
  for (const [field, to] of Object.entries(changes)) {
    if (isSecret(resource, field)) {
      diff[field] = SECRET_CHANGED;
    } else if (resource.fields.writable[field]?.type === "json") {
      diffInto(diff, field, server[field], to);
    } else {
      diff[field] = { from: server[field] ?? null, to };
    }
  }
  return diff;
}

/** A write's result line for `record`. */
function resultLine(
  resource: ResourceInfo,
  record: Pick<ResultLine, "id"> & Record<string, unknown>,
  rest: Pick<ResultLine, "action" | "_skipped" | "_reason" | "_diff">,
): ResultLine {
  return { ...resultIdentity(resource, recordId(record), record), ...rest };
}

/** The record a write should leave: {@link composePayload}, then the `--set` and `--unset` paths. */
async function compose<T extends ResourceRecord>(
  { resource, operations }: RunContext<T>,
  line: InputRecord | undefined,
  patch: FlagPatch,
  base?: Payload,
): Promise<Payload> {
  try {
    return await applyPaths(
      composePayload(resource.fields, line, patch, base),
      patch.paths,
      operations.pathType,
    );
  } catch (maybeError) {
    // The record decides a path's type, so a value that doesn't fit one record fails that record.
    if (line && maybeError instanceof CrudError && maybeError.usage) {
      throw new CrudError(maybeError.message, { cause: maybeError });
    }
    throw maybeError;
  }
}

/**
 * The record as it would be after the write, checked before sending it.
 * Exit 2 when the flags alone hold the payload: the call itself is wrong.
 */
function assertRequired(
  resource: ResourceInfo,
  record: Payload,
  { fromFlags }: { fromFlags: boolean },
): void {
  const missing = missingRequired(resource.fields, record);
  if (missing.length > 0) {
    const message = `Missing required fields: ${missing.join(", ")}.`;
    throw fromFlags ? usageError(message) : new CrudError(message);
  }
}

/**
 * Client-side checks for a dry run: what the API would reject that the CLI can
 * know without writing. Limits on how many records a space holds and rules on
 * values beyond their type, such as a valid endpoint address, are only caught
 * by a real run. Only values the write adds are checked: the API keeps values
 * a record already has, even ones the allowed list leaves out, such as an
 * action the space's plan no longer includes.
 */
async function validateForDryRun<T extends ResourceRecord>(
  context: RunContext<T>,
  payload: Payload,
  { takenNames, current }: { takenNames: (name: unknown) => boolean; current?: T },
): Promise<void> {
  const { resource, operations } = context;
  const name = nameOf(resource, payload);
  if (resource.nameField && name !== undefined && takenNames(name)) {
    throw new CrudError(`A ${resource.noun.singular} with this ${resource.nameField} exists.`, {
      details: { [resource.nameField]: ["has already been taken"] },
    });
  }
  for (const [field, lookup] of Object.entries(operations.allowedValues ?? {})) {
    const kept = toList(current?.[field]);
    const added = toList(payload[field]).filter((item) => !kept.includes(item));
    if (added.length === 0) {
      continue;
    }
    const allowed = await lookup();
    const invalid = added.filter((item) => !allowed.includes(String(item)));
    if (invalid.length > 0) {
      throw new CrudError(`${field} has values the API does not accept: ${invalid.join(", ")}.`, {
        details: { [field]: ["not allowed"] },
        allowedValues: { [field]: allowed },
      });
    }
  }
}

export function announceDryRun(dryRun: boolean | undefined): void {
  if (dryRun) {
    announce("Dry run: nothing is written.");
  }
}

/** A 404: the record is not there, or went away after this run listed it. */
export function isGone(maybeError: unknown): boolean {
  return toCrudError(maybeError).status === 404;
}

/**
 * With `--if-exists`, a delete of a record that is not there: what the delete
 * was for, so a rerun passes. A target named on the command line is repeated
 * only as an ID, or as a key of a resource without secret fields: otherwise it
 * may be a misplaced secret.
 */
function alreadyDeleted(
  resource: ResourceInfo,
  record: Record<string, unknown> | undefined,
  target?: string,
): ResultLine {
  const skip = { action: "skip", _skipped: true, _reason: "not_found" } as const;
  if (resource.keyField) {
    const echoed = resource.secretFields.length === 0 ? target : undefined;
    return { [resource.keyField]: record?.[resource.keyField] ?? echoed ?? null, ...skip };
  }
  const id =
    typeof record?.id === "number"
      ? record.id
      : target === undefined
        ? undefined
        : targetId(target);
  const named =
    target !== undefined && record === undefined && resource.secretFields.length === 0
      ? resource.targetKey?.(target)
      : undefined;
  // With the record's own fields, such as a piped story's uuid, so the line still names it.
  return {
    ...resultIdentity(resource, id ?? null, record),
    ...(named && named !== "id" && { [named]: target }),
    ...skip,
  };
}

/**
 * Asks before a delete, naming each record a target found and what its delete takes with it.
 * Targets that found nothing fail on their own line.
 */
async function confirmDelete<T extends ResourceRecord>(
  { resource, operations }: RunContext<T>,
  records: T[],
  options: { yes: boolean; dryRun: boolean; readsStdin: boolean },
  /** Filled with each record's plan, by ID, so the delete reuses what the prompt named. */
  plans?: Map<unknown, Promise<DeletePlan<T>>>,
): Promise<boolean> {
  // A record without an `id` is the same object each time a target finds it.
  const unique = [...new Map(records.map((record) => [record.id ?? record, record])).values()];
  if (unique.length === 0 || options.yes || options.dryRun) {
    return true;
  }
  const { noun } = resource;
  const labels: string[] = [];
  for (const record of unique) {
    let taken: T[] = [];
    if (operations.planDelete) {
      const plan = operations.planDelete(record, { deleted: new Set() });
      plans?.set(record.id, plan);
      try {
        const planned = await plan;
        taken = "records" in planned ? planned.records.filter(({ id }) => id !== record.id) : [];
      } catch {
        // Its line fails with the plan's error, so the prompt doesn't offer to delete it.
        continue;
      }
    }
    const id = recordId(record);
    const name = `${noun.singular} "${String(nameOf(resource, record) ?? id)}"`;
    labels.push(
      sanitize(resource.label?.(record, taken) ?? (id === null ? name : `${name} (ID ${id})`)),
    );
  }
  if (labels.length === 0) {
    return true;
  }
  return confirmWrite(
    () =>
      labels.length === 1
        ? `Delete ${labels[0]}?`
        : `Delete ${labels.length} ${noun.plural}: ${labels.join(", ")}?`,
    options,
  );
}

function notFoundForLine(resource: ResourceInfo, line: InputRecord): CrudError {
  const key = resource.keyField ?? (hasId(line) ? "ID" : (resource.nameField ?? "ID"));
  return new CrudError(`No ${resource.noun.singular} matches the record's ${key}.`);
}

/** The ID of the record a line names, for the error when the space does not have it. */
function lineId(line: InputRecord | undefined): number | undefined {
  return typeof line?.id === "number" ? line.id : undefined;
}

/**
 * Keeps the run's copy of the space current, so a later line sees an earlier
 * write. `previous` is the copy's own record, found before the write.
 */
function replaceRecord<T extends ResourceRecord>(records: T[], previous: T, next: T): void {
  const index = records.indexOf(previous);
  if (index !== -1) {
    records[index] = next;
  }
}

function removeRecord<T extends ResourceRecord>(records: T[], record: T): void {
  const index = records.indexOf(record);
  if (index !== -1) {
    records.splice(index, 1);
  }
}

/**
 * After a lookup found nothing: a missing space or a rejected token is
 * reported as such, not as a missing story. Skipped after a successful
 * lookup, so it adds no request there.
 */
async function checkSpace(spaceId: number): Promise<void> {
  try {
    await getMapiClient().spaces.get({ path: { space_id: spaceId }, throwOnError: true });
  } catch (maybeError) {
    if (isGone(maybeError)) {
      throw new CrudError("No space has this ID, or the access token cannot see it.", {
        status: 404,
        // Every further lookup would fail the same way.
        stopsBatch: true,
        cause: maybeError,
      });
    }
    throw maybeError;
  }
}

/**
 * With the resource's own lookup when it has one. Otherwise by ID with one
 * request, and by name, or an all-digit name, through the list.
 */
async function findTarget<T extends ResourceRecord>(
  context: RunContext<T>,
  target: string,
): Promise<T> {
  const record = await lookUpTarget(context, target);
  if (record) {
    return record;
  }
  await checkSpace(context.spaceId);
  throw targetNotFound(context.resource);
}

/** The record `target` names, or `undefined` when the space does not have it. */
async function lookUpTarget<T extends ResourceRecord>(
  context: RunContext<T>,
  target: string,
): Promise<T | undefined> {
  try {
    return await lookUp(context, target);
  } catch (maybeError) {
    if (!isGone(maybeError)) {
      throw maybeError;
    }
  }
  return undefined;
}

/** The first of the resource's line keys a piped line has, which names its record. */
function lineKey(resource: ResourceInfo & Pick<CrudResource, "lineKeys">, line: InputRecord) {
  const keys = resource.lineKeys ?? ["id"];
  const key = keys.find((candidate) => line[candidate] !== undefined && line[candidate] !== null);
  if (key === undefined) {
    throw new CrudError(`The record has none of ${keys.join(", ")}.`);
  }
  const value = line[key];
  if (key === "id" ? typeof value !== "number" : typeof value !== "string") {
    throw new CrudError(`"${key}" takes ${key === "id" ? "a number" : "a string"}.`);
  }
  return key;
}

/** For a resource with `find`: the record a piped line names by `key`, or `undefined` when the space does not have it. */
async function lookUpLine<T extends ResourceRecord>(
  { operations }: RunContext<T>,
  line: InputRecord,
  key: string,
): Promise<T | undefined> {
  try {
    return await operations.find?.(String(line[key]), key);
  } catch (maybeError) {
    if (!isGone(maybeError)) {
      throw maybeError;
    }
  }
  return undefined;
}

function lineNotFound(resource: ResourceInfo, key: string): CrudError {
  return new CrudError(`No ${resource.noun.singular} matches the record's ${key}.`);
}

/**
 * For a resource with `find`: the record a piped line names, by the first of
 * the resource's line keys the line has. The space is checked once a lookup
 * first finds nothing, so a missing space fails the run once, not every line.
 */
async function findLine<T extends ResourceRecord>(
  context: RunContext<T>,
  line: InputRecord,
  checkSpaceOnce: () => Promise<void>,
): Promise<T> {
  const key = lineKey(context.resource, line);
  const record = await lookUpLine(context, line, key);
  if (record) {
    return record;
  }
  await checkSpaceOnce();
  throw lineNotFound(context.resource, key);
}

async function lookUp<T extends ResourceRecord>(
  { resource, operations }: RunContext<T>,
  target: string,
): Promise<T | undefined> {
  if (operations.find) {
    return operations.find(target);
  }
  const { get } = operations;
  const id = targetId(target);
  if (get && id !== undefined) {
    try {
      return await get(id);
    } catch (maybeError) {
      if (!isGone(maybeError)) {
        throw maybeError;
      }
    }
  }
  if (!operations.list) {
    return undefined;
  }
  const record = resolveTarget(target, await listAll(operations), resource);
  const recordIdToGet = recordId(record);
  return get && recordIdToGet !== null ? get(recordIdToGet) : record;
}

function listRecords<T extends ResourceRecord>(operations: CrudOperations<T>): AsyncIterable<T> {
  if (!operations.list) {
    throw new CrudError("This resource can't be listed.", { unexpected: true });
  }
  return operations.list();
}

/** Every record, for the verbs that look up names or diff against the server. */
async function listAll<T extends ResourceRecord>(operations: CrudOperations<T>): Promise<T[]> {
  const records: T[] = [];
  for await (const record of listRecords(operations)) {
    records.push(record);
  }
  return records;
}

type CreateTarget<T extends ResourceRecord> = NonNullable<CrudResource<T>["createTarget"]>;

/** Never repeats the value: a misplaced secret stays out of the error. */
function assertTargetFieldsNotInFlags<T extends ResourceRecord>(
  createTarget: CreateTarget<T>,
  patch: FlagPatch,
): void {
  const given = new Set([
    ...Object.keys(patch.assignments),
    ...Object.keys(patch.data ?? {}),
    ...patch.paths.map((path) => path.field),
  ]);
  const field = createTarget.fields.find((candidate) => given.has(candidate));
  if (field) {
    throw usageError(`"${field}" comes from the ${createTarget.label}. Leave it out.`);
  }
}

/** The target a piped line gives, in the resource's `lineKey`. */
function lineTarget<T extends ResourceRecord>(
  createTarget: CreateTarget<T>,
  line: InputRecord,
): string {
  const value = line[createTarget.lineKey];
  if (value === undefined || value === null) {
    throw new CrudError(`The record has no ${createTarget.lineKey}.`);
  }
  if (typeof value !== "string") {
    throw new CrudError(`"${createTarget.lineKey}" takes a string.`);
  }
  return value;
}

/** A piped line without the fields its target decides, such as a story's parent from another space. */
function withoutTargetFields<T extends ResourceRecord>(
  createTarget: CreateTarget<T>,
  line: InputRecord,
): InputRecord {
  const fields: readonly string[] = [...createTarget.fields, ...(createTarget.dropped ?? [])];
  return Object.fromEntries(
    Object.entries(createTarget.fromLine?.(line) ?? line).filter(([key]) => !fields.includes(key)),
  );
}

/**
 * `create` for a resource whose records go to a target, such as a story at a
 * full slug (ADR-0046): stdin is streamed, and `--if-not-exists` and dry runs
 * look each target up with `find` instead of listing the space.
 */
async function createAtTargets<T extends ResourceRecord>(
  context: RunContext<T>,
  createTarget: CreateTarget<T>,
  scrubber: SecretScrubber,
  input: string,
  patch: FlagPatch,
  options: CreateOptions,
): Promise<void> {
  const { resource, operations } = context;
  if (!operations.find || !operations.placeAt) {
    throw new CrudError("A create target needs find and placeAt.", { unexpected: true });
  }
  const { find, placeAt } = operations;
  const readsStdin = input === STDIN_ARGUMENT;
  if (readsStdin) {
    assertStdinIsNotATerminal();
  }
  const dryRun = Boolean(options.dryRun);
  announceDryRun(dryRun);
  let spaceCheck: Promise<void> | undefined;
  const checkSpaceOnce = () => (spaceCheck ??= checkSpace(context.spaceId));
  // A new record has no `json` field yet for a `--set` path to go into.
  const base = Object.fromEntries(patch.paths.map(({ field }) => [field, {}]));
  /** Targets a dry run would create, so a later line sees them as a real run would. */
  const planned = new Set<string>();
  /** What a dry run prints for a record a real run would create: no ID yet. */
  const wouldCreate = (target: string, payload: Payload): ResultLine =>
    resultLine(
      resource,
      { id: null, ...payload, [createTarget.lineKey]: target },
      { action: "create", _diff: toDiff(resource, payload, {}) },
    );

  await runBatch({
    verb: "create",
    noun: resource.noun,
    items: readsStdin ? streamItems(scrubber) : [{ value: undefined }],
    dryRun,
    operations,
    scrubber,
    verbose: Boolean(options.verbose),
    handle: async ({ value: line }, batch: BatchContext): Promise<ResultLine> => {
      try {
        return await createOne(line, batch);
      } catch (maybeError) {
        // A missing space fails the run once, also when no lookup ran before the write.
        if (isGone(maybeError)) {
          await checkSpaceOnce();
        }
        throw maybeError;
      }
    },
  });

  async function createOne(
    line: InputRecord | undefined,
    batch: BatchContext,
  ): Promise<ResultLine> {
    const target = line ? lineTarget(createTarget, line) : input;
    const fromFlags = line === undefined;
    if (line) {
      assertTargetFieldsNotInFlags(createTarget, patch);
    }
    const payload = await compose(
      context,
      line && withoutTargetFields(createTarget, line),
      patch,
      base,
    );
    scrubber.collect(payload);
    // A dry run looks too, to fail where the real run would.
    let absent = false;
    if (options.ifNotExists || dryRun) {
      let existing: T | undefined;
      try {
        // Whether it exists, not its content: the skip line doesn't show it.
        existing = await find(target, createTarget.lineKey, { content: false });
      } catch (maybeError) {
        if (!isGone(maybeError)) {
          throw maybeError;
        }
      }
      if (!existing && planned.has(target)) {
        if (options.ifNotExists) {
          return resultLine(
            resource,
            { id: null, [createTarget.lineKey]: target },
            { action: "skip", _skipped: true, _reason: "exists" },
          );
        }
        throw new CrudError(
          `An earlier line of this dry run creates a ${resource.noun.singular} with this ${createTarget.label}.`,
          { details: { [createTarget.lineKey]: ["has already been taken"] } },
        );
      }
      if (existing && options.ifNotExists) {
        return resultLine(resource, existing, {
          action: "skip",
          _skipped: true,
          _reason: "exists",
        });
      }
      if (existing) {
        batch.id = recordId(existing) ?? undefined;
        throw new CrudError(`A ${resource.noun.singular} with this ${createTarget.label} exists.`, {
          details: { [createTarget.lineKey]: ["has already been taken"] },
        });
      }
      await checkSpaceOnce();
      absent = true;
    }
    assertRequired(resource, payload, { fromFlags });
    await operations.check?.(payload);
    const placed = await placeAt(target, payload, {
      dryRun,
      fromFlags,
      notFound: checkSpaceOnce,
      created: (at, body, record) => {
        if (!record) {
          planned.add(at);
        }
        return batch.write(
          record ? resultLine(resource, record, { action: "create" }) : wouldCreate(at, body),
        );
      },
    });
    scrubber.collect(placed);
    if (dryRun) {
      planned.add(target);
      return wouldCreate(target, placed);
    }
    const created = await operations.create(placed, target, { absent });
    return resultLine(resource, created, { action: "create" });
  }
}

/**
 * `unknown option '--secret=value'`: commander repeats the value, which can be
 * a secret. Greedy up to the last quote, so a quote inside the value does not
 * end the match early, and across lines, for a value such as pretty-printed
 * JSON.
 */
const INLINE_OPTION_VALUE = /'(--?[^=' ]+)=.*'/gs;

function toUsageMessage(text: string): string {
  return text
    .replace(/^error:\s*/i, "")
    .replace(INLINE_OPTION_VALUE, "'$1=…'")
    .trim()
    .replace(/\s*\n\s*/g, " ");
}

/** Errors from commander itself (an unknown flag, a missing argument) take the CRUD error path. */
function withCrudErrors(command: Command): Command {
  return command
    .helpOption("-h, --help", "Display help for command")
    .exitOverride()
    .configureOutput({
      outputError: (text) =>
        reportError(usageError(toUsageMessage(text)), { hint: usageHint(command) }),
      // Only help shown as an error reaches here: for a missing subcommand, or
      // for `help <unknown>`.
      writeErr: (text) => {
        const [first, helpTarget] = command.args;
        if (first === "help" && helpTarget !== undefined) {
          reportError(usageError(`unknown command '${helpTarget}'`), {
            hint: usageHint(command),
          });
          return;
        }
        if (getStderrTarget() === "terminal") {
          process.stderr.write(text);
          process.exitCode = EXIT_CODE_USAGE_ERROR;
          return;
        }
        const verbs = command.commands.map((verb) => verb.name()).join(", ");
        reportError(usageError(`Pass a command: ${verbs}.`));
      },
    });
}

/**
 * A target argument that is optional to commander but required in help: a
 * missing one gets the hint about `-` instead of commander's error.
 */
export function addTargetArgument(command: Command, noun: string, description: string): Command {
  const name = argumentName(noun);
  return command.argument(`[${name}]`, description).usage(`[options] <${name}>`);
}

/** A noun as an argument name: `preview URL` → `preview-url`. */
function argumentName(noun: string): string {
  return noun.replaceAll(" ", "-").toLowerCase();
}

function addResourceOption(command: Command, { flags, description, parse }: ResourceOption): void {
  const option = new Option(flags, description);
  command.addOption(parse ? option.argParser(parse) : option);
}

/** A verb of a resource command; a resource's own verbs, such as `install`, use it too. */
export function addVerbCommand(
  parent: Command,
  name: string,
  {
    help: { docsUrl, examples, notes },
    options,
  }: { help: VerbHelp; options?: Partial<Record<string, readonly ResourceOption[]>> },
): Command {
  const command = addHelpFooter(withCrudErrors(new Command(name)), {
    examples: examples[name] ?? [],
    notes: notes?.[name],
    lines: () => [`Docs: ${docsUrl}/${name}`],
  });
  for (const option of options?.[name] ?? []) {
    addResourceOption(command, option);
  }
  crudCommands.add(command);
  parent.addCommand(command);
  return command;
}

export function addSpaceOption(command: Command): Command {
  return command.option("-s, --space <space>", "space ID");
}

export function addDryRunOption(command: Command, description: string): Command {
  return command.option("-d, --dry-run", description);
}

function hasNullableField(resource: ResourceInfo): boolean {
  return Object.values(resource.fields.writable).some((field) => field.nullable);
}

/** Records without an `id` carry no `updated_at` to compare, so they get no `--force`. */
function addForceOption(
  command: Command,
  resource: ResourceInfo,
  verb: "write" | "delete",
): Command {
  if (resource.keyField) {
    return command;
  }
  return command.option(
    "--force",
    `${verb} records whose ${resource.noun.singular} changed since they were read; only with -`,
  );
}

function addPayloadOptions(
  command: Command,
  resource: ResourceInfo,
  { unset, dataHelp, dryRunHelp }: { unset: boolean; dataHelp: string; dryRunHelp: string },
): Command {
  const fields = Object.keys(resource.fields.writable);
  const fieldNames = {
    known: fields,
    visible: fields.filter((field) => !isSecret(resource, field)),
  };
  const nullableFields = fields.filter((field) => resource.fields.writable[field].nullable);
  const hasJson = fields.some((field) => resource.fields.writable[field].type === "json");
  const paths = hasJson ? ", or a dotted path into a JSON field" : "";
  const hasListField = fields.some((field) => resource.fields.writable[field].type === "string[]");
  command
    .option(
      "--set <field=value>",
      `set a field${paths}, repeatable. Fields: ${fields.join(", ")}${hasListField ? ". Lists are comma-separated" : ""}`,
      (value: string, previous: RedactedOption[] = []) => [
        ...previous,
        redactedSet(value, fieldNames),
      ],
    )
    .option("--data <json>", dataHelp, (value: string, previous: RedactedOption[] = []) => [
      ...previous,
      redactedData(value, fieldNames),
    ]);
  if (unset && nullableFields.length > 0) {
    command.option(
      "--unset <field>",
      `clear a field${paths}, repeatable. Fields: ${nullableFields.join(", ")}`,
      (value: string, previous: RedactedOption[] = []) => [
        ...previous,
        redactedField(value, fieldNames),
      ],
    );
  }
  return addDryRunOption(command, dryRunHelp);
}

export const STDIN_HELP = "JSONL, a JSON object, or objects back to back";

/**
 * A top-level command for a resource that has none yet, such as `webhooks`.
 * Its own errors (an unknown subcommand) take the CRUD error path too.
 */
export function createCrudCommand(
  program: Command,
  {
    name,
    description,
    help,
  }: {
    name: string;
    description: string;
    help: { docsUrl: string; examples: HelpExample[]; notes?: readonly string[] };
  },
): Command {
  const group = withCrudErrors(new Command(name))
    .description(description)
    .helpCommand("help [command]", "Display help for command");
  const command = addHelpFooter(group, {
    examples: help.examples,
    notes: help.notes,
    lines: (cmd) => [
      `Run "${commandPath(cmd)} <command> --help" for a command's options and examples.`,
      `Docs: ${help.docsUrl}`,
    ],
  });
  program.addCommand(command);
  return command;
}

/**
 * Adds `list`, `get`, `create`, `update` and `delete` for `resource` to
 * `parent`, or the subset `verbs` names, for a parent that already has some of
 * them.
 */
export function addCrudVerbs<T extends ResourceRecord>(
  parent: Command,
  definition: CrudResource<T>,
  { verbs = CRUD_VERBS }: { verbs?: readonly CrudVerb[] } = {},
): void {
  const resource = { ...definition, nameField: definition.keyField ?? definition.nameField };
  const { noun } = resource;
  // List each verb with its usage line, so a required target shows as `<target>`.
  parent.configureHelp({
    ...parent.configureHelp(),
    subcommandTerm: (verb) => `${verb.name()} ${verb.usage()}`,
  });
  const targetHelp = `${noun.singular} ${describeTarget(resource)}`;

  const builders: Record<CrudVerb, () => void> = {
    list: () => {
      const { columns } = resource;
      if (!columns) {
        throw new Error(`A list of ${noun.plural} needs table columns.`);
      }
      const command = addSpaceOption(
        addVerbCommand(parent, "list", resource)
          .description(`List the space's ${noun.plural}`)
          .option("--limit <n>", `stop after this many ${noun.plural}`),
      );
      command.action(
        action(resource, async (_scrubber, _options: ListOptions, cmd: Command) => {
          const options = optionsOf<ListOptions>(cmd);
          const limit = parseLimit(options.limit, usageError);
          const records = listRecords(connect(resource, options, "list").operations);
          async function* withoutSecrets() {
            for await (const record of records) {
              yield stripSecrets(record, resource.secretFields);
            }
          }
          const output = createResultOutput({ columns, limit });
          try {
            await pipeline(Readable.from(withoutSecrets()), output.sink, {
              signal: output.signal,
            });
          } catch (error) {
            // `list --limit 5` and `list | head -5` got what they asked for.
            if (!deliberateStop(error, output.signal)) {
              throw error;
            }
          } finally {
            output.close();
            // A failed page still shows the rows before it, as piped lines do.
            await output.flush();
          }
          if (output.written === 0 && getStdoutTarget() === "terminal") {
            announce(`No ${noun.plural} in this space.`);
          }
          getReporter().finalize();
        }),
      );
    },

    get: () => {
      const command = addSpaceOption(
        addVerbCommand(parent, "get", resource)
          .description(`Print one ${noun.singular}`)
          .argument(`<${argumentName(noun.singular)}>`, targetHelp),
      );
      command.action(
        action(
          resource,
          async (_scrubber, target: string, _options: CommonOptions, cmd: Command) => {
            const context = connect(resource, optionsOf<CommonOptions>(cmd), "get");
            const record = stripSecrets(await findTarget(context, target), resource.secretFields);
            if (getStdoutTarget() === "terminal") {
              const { view } = resource;
              const fields = renderFields(view ? view.fields(record) : record);
              const bodies = Object.entries(view?.body?.(record) ?? {})
                .map(([field, value]) => renderBody(field, value))
                .filter((body) => body !== undefined);
              await page(`${[fields, ...bodies].join("\n\n")}\n`);
            } else {
              getUI().writeMachineOutput(JSON.stringify(record));
            }
            getReporter().finalize();
          },
        ),
      );
    },

    create: () => {
      const { createTarget } = resource;
      const verb = addVerbCommand(parent, "create", resource).description(
        `Create a ${noun.singular}, or many from stdin with -`,
      );
      // Help lists only the fields `--set` takes, without the ones a target decides.
      const hidden: readonly string[] = createTarget?.fields ?? [];
      const settable = {
        ...resource,
        fields: {
          ...resource.fields,
          writable: Object.fromEntries(
            Object.entries(resource.fields.writable).filter(([field]) => !hidden.includes(field)),
          ),
        },
      };
      const command = addSpaceOption(
        addPayloadOptions(
          createTarget
            ? addTargetArgument(
                verb,
                createTarget.argument,
                `${createTarget.description}, or - to read ${STDIN_HELP} from stdin`,
              )
            : verb.argument("[-]", `read ${noun.plural} from stdin: ${STDIN_HELP}`),
          settable,
          {
            unset: false,
            dryRunHelp: "validate and print what would be created, without writing",
            dataHelp:
              "fields as a JSON object, applied to every record with -; --set takes precedence",
          },
        ).option(
          "--if-not-exists",
          `skip a ${noun.singular} whose ${createTarget?.label ?? resource.nameField ?? "name"} exists, so reruns pass`,
        ),
      );
      command.action(
        action(
          resource,
          async (scrubber, input: string | undefined, _options: CreateOptions, cmd: Command) => {
            const options = optionsOf<CreateOptions>(cmd);
            if (!createTarget) {
              assertDashArgument(input);
            }
            const patch = readFlagPatch(resource, options);
            if (createTarget) {
              if (input === undefined) {
                throw usageError(
                  `Pass the ${createTarget.label} of the ${noun.singular} to create, or \`-\` to read ${noun.plural} from stdin.`,
                );
              }
              if (input !== STDIN_ARGUMENT) {
                assertTargetFieldsNotInFlags(createTarget, patch);
              }
              const context = connect(resource, options, "create");
              if (input !== STDIN_ARGUMENT) {
                noticeIgnoredStdin();
              }
              await createAtTargets(context, createTarget, scrubber, input, patch, options);
              return;
            }
            if (input === undefined && !hasFlagPatch(options)) {
              throw usageError(
                `Pass fields with --set or --data, or \`-\` to read ${noun.plural} from stdin.`,
              );
            }
            if (options.ifNotExists && !resource.nameField) {
              throw usageError(`--if-not-exists needs a unique name, which ${noun.plural} lack.`);
            }
            const context = connect(resource, options, "create");
            if (input === undefined) {
              noticeIgnoredStdin();
            }
            const items: BatchItem<InputRecord | undefined>[] =
              input === STDIN_ARGUMENT ? await readItems(scrubber) : [{ value: undefined }];
            announceDryRun(options.dryRun);

            // A wrong space fails here once, not once per record.
            const needsList = options.ifNotExists || options.dryRun || items.length > 1;
            const existing = needsList ? await listAll(context.operations) : [];
            /** Taken names and their IDs, including those this run creates. A dry run has no IDs yet. */
            const takenNames = new Map<unknown, number | null>(
              existing.map((record) => [nameOf(resource, record), recordId(record)]),
            );

            await runBatch({
              verb: "create",
              noun,
              keyField: resource.keyField,
              items,
              dryRun: Boolean(options.dryRun),
              operations: context.operations,
              scrubber,
              verbose: Boolean(options.verbose),
              handle: async ({ value: line }, batch: BatchContext) => {
                batch.name = errorName(resource, line);
                const payload = await compose(context, line, patch);
                batch.name = errorName(resource, payload);
                scrubber.collect(payload);
                const name = nameOf(resource, payload);
                if (options.ifNotExists && takenNames.has(name)) {
                  return {
                    ...resultIdentity(resource, takenNames.get(name) ?? null, payload),
                    action: "skip",
                    _skipped: true,
                    _reason: "exists",
                  };
                }
                assertRequired(resource, payload, { fromFlags: line === undefined });
                if (options.dryRun) {
                  await validateForDryRun(context, payload, {
                    takenNames: (candidate) => takenNames.has(candidate),
                  });
                  takenNames.set(name, null);
                  return {
                    ...resultIdentity(resource, null, payload),
                    action: "create",
                    _diff: toDiff(resource, changedFields(resource.fields, payload, {}), {}),
                  };
                }
                const created = await context.operations.create(payload);
                takenNames.set(name, recordId(created));
                return {
                  ...resultIdentity(resource, recordId(created), created),
                  action: "create",
                };
              },
            });
          },
        ),
      );
    },

    update: () => {
      const updatable = { ...resource, fields: resource.updateFields ?? resource.fields };
      const command = addSpaceOption(
        addForceOption(
          addPayloadOptions(
            addTargetArgument(
              addVerbCommand(parent, "update", updatable).description(
                `Update a ${noun.singular}, or many from stdin with -`,
              ),
              noun.singular,
              `${targetHelp}, or - to read ${STDIN_HELP} from stdin`,
            ),
            updatable,
            {
              unset: true,
              dryRunHelp: "validate and print what would change, without writing",
              dataHelp: `fields as a JSON object, merged into the record as a JSON Merge Patch; ${
                hasNullableField(resource) ? "--set and --unset take" : "--set takes"
              } precedence`,
            },
          ),
          updatable,
          "write",
        ),
      );
      command.action(
        action(
          updatable,
          async (scrubber, target: string | undefined, _options: UpdateOptions, cmd: Command) => {
            const options = optionsOf<UpdateOptions>(cmd);
            if (target === undefined) {
              throw usageError(
                `Pass the ${noun.singular} to update, or \`-\` to read ${noun.plural} from stdin.`,
              );
            }
            const patch = readFlagPatch(updatable, options);
            const readsStdin = target === STDIN_ARGUMENT;
            if (!readsStdin && !hasFlagPatch(options)) {
              throw usageError(
                `Nothing to update: pass --set, --unset, or --data.${
                  "publish" in options && options.publish === true
                    ? ` --publish publishes only a ${noun.singular} that this command changes.`
                    : ""
                }`,
              );
            }
            assertForceFitsTarget(options.force, readsStdin);
            const context = connect(updatable, options, "update");
            if (!readsStdin) {
              noticeIgnoredStdin();
            }
            const force = Boolean(options.force);

            if (context.operations.find) {
              // Fetched one by one, so stdin is streamed: the run never holds the selection.
              if (readsStdin) {
                assertStdinIsNotATerminal();
              }
              announceDryRun(options.dryRun);
              const checkSpaceOnce = onceUnlessRejected(() => checkSpace(context.spaceId));
              await runBatch({
                verb: "update",
                noun,
                items: readsStdin ? streamItems(scrubber) : [{ value: undefined }],
                dryRun: Boolean(options.dryRun),
                operations: context.operations,
                scrubber,
                verbose: Boolean(options.verbose),
                handle: async ({ value: line }, batch: BatchContext): Promise<ResultLine> => {
                  const server = line
                    ? await findLine(context, line, checkSpaceOnce)
                    : await findTarget(context, target);
                  batch.id = recordId(server) ?? undefined;
                  scrubber.collect(server);
                  const desired = await compose(context, line, patch, server);
                  scrubber.collect(desired);
                  const changes = changedFields(updatable.fields, desired, server);
                  // Unchanged first: a write that changes nothing can't undo an edit (ADR-0046).
                  if (Object.keys(changes).length === 0) {
                    return resultLine(updatable, server, {
                      action: "skip",
                      _skipped: true,
                      _reason: "unchanged",
                    });
                  }
                  assertFresh(
                    updatable,
                    line,
                    server,
                    force,
                    context.operations.staleReason?.(server),
                  );
                  assertRequired(updatable, desired, { fromFlags: line === undefined });
                  await context.operations.check?.(changes, server);
                  if (options.dryRun) {
                    return resultLine(updatable, server, {
                      action: "update",
                      _diff: toDiff(updatable, changes, server),
                    });
                  }
                  const updated = await context.operations.update(server, changes, { force });
                  return resultLine(updatable, updated, { action: "update" });
                },
              });
              return;
            }

            const items = readsStdin ? await readItems(scrubber) : [{ value: undefined }];
            announceDryRun(options.dryRun);
            const records = await listAll(context.operations);

            await runBatch({
              verb: "update",
              noun,
              keyField: updatable.keyField,
              items,
              dryRun: Boolean(options.dryRun),
              operations: context.operations,
              scrubber,
              verbose: Boolean(options.verbose),
              handle: async ({ value: line }, batch: BatchContext): Promise<ResultLine> => {
                batch.name = errorName(updatable, line);
                const server = line
                  ? findForLine(updatable, line, records)
                  : resolveTarget(target, records, updatable);
                if (!server) {
                  batch.id = lineId(line);
                  throw notFoundForLine(updatable, line ?? {});
                }
                batch.id = recordId(server) ?? undefined;
                batch.name = errorName(updatable, server);
                scrubber.collect(server);

                const desired = await compose(context, line, patch, server);
                scrubber.collect(desired);
                const changes = changedFields(updatable.fields, desired, server);
                // Unchanged first, so a rerun of an applied update skips its records (ADR-0046).
                if (Object.keys(changes).length === 0) {
                  return {
                    ...resultIdentity(updatable, recordId(server), server),
                    action: "skip",
                    _skipped: true,
                    _reason: "unchanged",
                  };
                }
                assertFresh(updatable, line, server, force);
                assertRequired(updatable, desired, { fromFlags: line === undefined });
                if (options.dryRun) {
                  await validateForDryRun(context, changes, {
                    takenNames: (candidate) =>
                      records.some(
                        (record) => record !== server && nameOf(updatable, record) === candidate,
                      ),
                    current: server,
                  });
                  // Later lines see this one's changes, as they would in a real run.
                  replaceRecord(records, server, {
                    ...server,
                    ...changes,
                    updated_at: DRY_RUN_UPDATED_AT,
                  });
                  return {
                    ...resultIdentity(updatable, recordId(server), server),
                    action: "update",
                    _diff: toDiff(updatable, changes, server),
                  };
                }
                const updated = await context.operations.update(server, changes, { force });
                replaceRecord(records, server, updated);
                return {
                  ...resultIdentity(updatable, recordId(updated), updated),
                  action: "update",
                };
              },
            });
          },
        ),
      );
    },

    delete: () => {
      const argument = argumentName(noun.singular);
      const command = addSpaceOption(
        addDryRunOption(
          addForceOption(
            addVerbCommand(parent, "delete", resource)
              .description(`Delete one or more ${noun.plural}, or many from stdin with -`)
              // Optional to commander, so a missing one gets the hint about `-`.
              .argument(
                `[${argument}...]`,
                `${targetHelp}, one or more, or - to read ${STDIN_HELP} from stdin`,
              )
              .usage(`[options] <${argument}...>`)
              .option("--yes", "skip the confirmation prompt; required with -")
              .option(
                "--if-exists",
                `skip a ${noun.singular} the space does not have, so reruns pass`,
              ),
            resource,
            "delete",
          ),
          "print what would be deleted, without deleting",
        ),
      );
      command.action(
        action(
          resource,
          async (scrubber, targets: string[], _options: DeleteOptions, cmd: Command) => {
            const options = optionsOf<DeleteOptions>(cmd);
            if (targets.length === 0) {
              throw usageError(
                `Pass the ${noun.plural} to delete, or \`-\` to read ${noun.plural} from stdin.`,
              );
            }
            const readsStdin = targets.includes(STDIN_ARGUMENT);
            if (readsStdin && targets.length > 1) {
              throw usageError(
                `Pass \`-\` alone: ${noun.plural} come from stdin or the arguments.`,
              );
            }
            assertForceFitsTarget(options.force, readsStdin);
            const confirmOptions = {
              yes: Boolean(options.yes),
              dryRun: Boolean(options.dryRun),
              readsStdin,
            };
            // Before any request: the run cannot go ahead whatever the space holds.
            assertCanConfirm(confirmOptions);
            const context = connect(resource, options, "delete");
            if (!readsStdin) {
              noticeIgnoredStdin();
            }
            /** A piped record, or a target from the command line. */
            type Item = InputRecord | string;
            const targetItems = readsStdin ? [] : targets.map((target) => ({ value: target }));

            if (context.operations.find) {
              // Fetched one by one, so stdin is streamed: the run never holds the selection.
              if (readsStdin) {
                assertStdinIsNotATerminal();
              }
              const checkSpaceOnce = onceUnlessRejected(() => checkSpace(context.spaceId));
              // Looked up before the prompt, which names them; a failed lookup fails its own line.
              // One lookup per target: a second one for a repeated target would reject unhandled.
              const lookups = new Map(
                [...new Set(targetItems.map(({ value }) => value))].map((target) => [
                  target,
                  lookUpTarget(context, target),
                ]),
              );
              const looked = await Promise.allSettled(lookups.values());
              const prompted = new Map<unknown, Promise<DeletePlan<T>>>();
              const confirmed = await confirmDelete(
                context,
                looked.flatMap((result) =>
                  result.status === "fulfilled" && result.value ? [result.value] : [],
                ),
                confirmOptions,
                prompted,
              );
              if (!confirmed) {
                getUI().info(CANCELED);
                return;
              }
              announceDryRun(options.dryRun);
              // The API keeps uuids in lowercase, and a line may give one in uppercase.
              const trackingKey = (key: string, value: unknown) =>
                `${key}:${key === "uuid" ? String(value).toLowerCase() : String(value)}`;
              const keysOf = (record: Record<string, unknown>) =>
                [...new Set(["id", ...(resource.lineKeys ?? [])])].map((key) =>
                  trackingKey(key, record[key]),
                );
              /** What earlier deletes took with them, by each line key, so a later line for one is skipped. */
              const takenWith = new Map<string, T>();
              /** Every record this run deleted, so a folder's lines leave out what an earlier line deleted, in a dry run too. */
              const deletedIds = new Set<unknown>();
              const skipTaken = (record: T): ResultLine =>
                resultLine(resource, record, {
                  action: "skip",
                  _skipped: true,
                  _reason: "deleted_with_folder",
                });

              await runBatch<Item>({
                verb: "delete",
                noun,
                items: readsStdin ? streamItems(scrubber) : targetItems,
                dryRun: Boolean(options.dryRun),
                operations: context.operations,
                scrubber,
                verbose: Boolean(options.verbose),
                handle: async ({ value }, batch) => {
                  const line = typeof value === "string" ? undefined : value;
                  const target = typeof value === "string" ? value : undefined;
                  let key: string | undefined;
                  let server: T | undefined;
                  if (line) {
                    key = lineKey(resource, line);
                    // Before the lookup, which would find the story gone.
                    const taken = takenWith.get(trackingKey(key, line[key]));
                    if (taken) {
                      return skipTaken(taken);
                    }
                    server = await lookUpLine(context, line, key);
                  } else if (target !== undefined) {
                    server = await lookups.get(target);
                  }
                  if (!server) {
                    await checkSpaceOnce();
                    if (options.ifExists) {
                      return alreadyDeleted(resource, line, target);
                    }
                    batch.id =
                      lineId(line) ?? (target === undefined ? undefined : targetId(target));
                    throw key ? lineNotFound(resource, key) : targetNotFound(resource, target);
                  }
                  const takenTarget = takenWith.get(`id:${server.id}`);
                  if (takenTarget) {
                    return skipTaken(takenTarget);
                  }
                  // Named twice: what a real run finds after the first delete, in a dry run too.
                  if (deletedIds.has(server.id)) {
                    if (options.ifExists) {
                      return alreadyDeleted(resource, server);
                    }
                    throw key ? lineNotFound(resource, key) : targetNotFound(resource, target);
                  }
                  batch.id = recordId(server) ?? undefined;
                  scrubber.collect(server);
                  assertFresh(resource, line, server, Boolean(options.force));
                  // The prompt's plan, unless an earlier delete of this run may have changed it.
                  const plan = (await ((deletedIds.size === 0 && prompted.get(server.id)) ||
                    context.operations.planDelete?.(server, { deleted: deletedIds }))) ?? {
                    records: [server],
                  };
                  if ("skip" in plan) {
                    return resultLine(resource, server, {
                      action: "skip",
                      _skipped: true,
                      _reason: plan.skip,
                    });
                  }
                  if (!options.dryRun) {
                    try {
                      await context.operations.delete(server);
                    } catch (maybeError) {
                      if (options.ifExists && isGone(maybeError)) {
                        return alreadyDeleted(resource, server);
                      }
                      throw maybeError;
                    }
                  }
                  // In a dry run too, so it reports what a real run would.
                  for (const record of plan.records) {
                    if (record.id !== server.id) {
                      for (const recordKey of keysOf(record)) {
                        takenWith.set(recordKey, record);
                      }
                    }
                  }
                  const lines = plan.records
                    .filter((record) => record === server || !deletedIds.has(record.id))
                    .map((record) => resultLine(resource, record, { action: "delete" }));
                  for (const record of plan.records) {
                    deletedIds.add(record.id);
                  }
                  return lines;
                },
              });
              return;
            }

            const items = readsStdin ? await readItems(scrubber) : targetItems;
            const records = await listAll(context.operations);
            const findRecord = (value: Item): T | undefined =>
              typeof value === "string"
                ? findByTarget(value, records, resource)
                : findForLine(resource, value, records);

            if (!readsStdin) {
              const found = targets.flatMap((target): T[] => {
                try {
                  const record = findRecord(target);
                  return record ? [record] : [];
                } catch {
                  // An ambiguous target fails on its own line.
                  return [];
                }
              });
              if (!(await confirmDelete(context, found, confirmOptions))) {
                getUI().info(CANCELED);
                return;
              }
            }
            announceDryRun(options.dryRun);

            await runBatch<Item>({
              verb: "delete",
              noun,
              keyField: resource.keyField,
              items,
              dryRun: Boolean(options.dryRun),
              operations: context.operations,
              scrubber,
              verbose: Boolean(options.verbose),
              handle: async ({ value }, batch: BatchContext): Promise<ResultLine> => {
                const line = typeof value === "string" ? undefined : value;
                batch.name = errorName(resource, line);
                const server = findRecord(value);
                if (!server) {
                  if (options.ifExists) {
                    return alreadyDeleted(
                      resource,
                      line,
                      typeof value === "string" ? value : undefined,
                    );
                  }
                  batch.id = lineId(line);
                  throw line ? notFoundForLine(resource, line) : targetNotFound(resource);
                }
                batch.id = recordId(server) ?? undefined;
                batch.name = errorName(resource, server);
                scrubber.collect(server);
                assertFresh(resource, line, server, Boolean(options.force));
                if (!options.dryRun) {
                  try {
                    await context.operations.delete(server);
                  } catch (maybeError) {
                    if (options.ifExists && isGone(maybeError)) {
                      removeRecord(records, server);
                      return alreadyDeleted(resource, server);
                    }
                    throw maybeError;
                  }
                }
                // A later line for the same record finds it gone, in a dry run too.
                removeRecord(records, server);
                return { ...resultIdentity(resource, recordId(server), server), action: "delete" };
              },
            });
          },
        ),
      );
    },
  };

  for (const verb of verbs) {
    builders[verb]();
  }
}
