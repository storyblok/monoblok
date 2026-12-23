import { getLogger } from "../logger/logger";
import { getReporter } from "../reporter/reporter";
import { createResultOutput, SECRET_CHANGED } from "../pipe";
import type { Diff, MachineOutput } from "../pipe";
import { getStderrTarget, getUI } from "../ui";
import type { TableColumn } from "../ui";
import { EXIT_CODE_USAGE_ERROR } from "../../utils/error/exit-code";
import type { MalformedItem } from "../pipe/input";
import { reportError, stopsBatch, toCrudError, usageError } from "./errors";
import type { AllowedValues } from "./errors";
import type { SecretScrubber } from "./redact";
import type { ResultLine } from "../pipe";
import type { CrudOperations, Noun } from "./types";

/** `load` run once and its promise kept, unless it rejects: one failed request doesn't fail every later record. */
export function onceUnlessRejected<T>(load: () => Promise<T>): () => Promise<T> {
  let promise: Promise<T> | undefined;
  return () =>
    (promise ??= load().catch((error: unknown) => {
      promise = undefined;
      throw error;
    }));
}

/** Writes values to stdout, as JSONL or a table, and waits for a slow reader. */
export type ResultWriter<T> = {
  write: (value: T) => Promise<void>;
  end: () => Promise<void>;
};

export function createResultWriter<T>(columns: TableColumn<T>[]): ResultWriter<T> {
  const output: MachineOutput = createResultOutput({ columns });
  return {
    write: (value) =>
      new Promise<void>((resolve, reject) => {
        output.sink.write(value, (error) => (error ? reject(error) : resolve()));
      }),
    end: async () => {
      await new Promise<void>((resolve) => output.sink.end(resolve));
      await output.flush();
      output.close();
    },
  };
}

const formatValue = (value: unknown): string =>
  value === null || value === undefined
    ? "–"
    : typeof value === "string"
      ? value
      : JSON.stringify(value);

const describeChange = ([field, change]: [string, Diff[string]]): string =>
  change === SECRET_CHANGED
    ? `${field}: ${SECRET_CHANGED}`
    : `${field}: ${formatValue(change.from)} → ${formatValue(change.to)}`;

const describePending = (line: ResultLine): string | undefined =>
  line._pending && `left to do in Storyblok: ${line._pending.join(", ").replaceAll("_", " ")}`;

const describeResult = (line: ResultLine): string => {
  const details = line._reason
    ? line._reason.replaceAll("_", " ")
    : Object.entries(line._diff ?? {})
        .map(describeChange)
        .join("; ");
  return [details, describePending(line)].filter(Boolean).join("; ");
};

const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/** A record without an `id` is shown by its key field, such as `code`. */
function resultColumns(keyField: string | undefined): TableColumn<ResultLine>[] {
  const identity: TableColumn<ResultLine>[] = keyField
    ? [
        {
          header: capitalize(keyField),
          value: (line) => String(line[keyField] ?? ""),
          flexible: true,
        },
      ]
    : [
        { header: "ID", value: (line) => (line.id === null ? "" : String(line.id)) },
        { header: "Name", value: (line) => String(line.name ?? ""), flexible: true },
      ];
  return [
    {
      header: "Action",
      value: (line) => (line._dry_run ? `${line.action} (dry run)` : line.action),
    },
    ...identity,
    { header: "Details", value: describeResult },
  ];
}

const PAST_TENSE = {
  create: "Created",
  update: "Updated",
  delete: "Deleted",
  install: "Installed",
  uninstall: "Uninstalled",
} as const;

export type BatchVerb = keyof typeof PAST_TENSE;

export type BatchItem<T> = {
  /** The line on stdin the record starts on. Unset for a target named on the command line. */
  line?: number;
  value: T;
};

export type BatchContext = {
  /** The record's ID, once known, so a failure can name it. */
  id?: number;
  name?: string;
  /**
   * Writes a result line for another record the handler wrote on the way,
   * such as a parent folder it created, before the record's own.
   */
  write: (result: ResultLine) => Promise<void>;
};

/**
 * Adds the values a field accepts to a 422 on that field, so a caller sees
 * what to send instead without another command.
 */
async function withAllowedValues(
  maybeError: unknown,
  operations: Pick<CrudOperations, "allowedValues"> | undefined,
) {
  const error = toCrudError(maybeError);
  const lookups = operations?.allowedValues;
  if (error.status !== 422 || !error.details || !lookups) {
    return error;
  }
  const allowed: AllowedValues = {};
  for (const field of Object.keys(error.details)) {
    if (!Object.hasOwn(lookups, field)) {
      continue;
    }
    try {
      allowed[field] = await lookups[field]();
    } catch {
      // The values only help; the API's own error is what the caller needs.
    }
  }
  return Object.keys(allowed).length > 0 ? error.withAllowedValues(allowed) : error;
}

/**
 * Prints a notice on a terminal only: a program reading stderr gets error
 * lines and nothing else.
 */
export function announce(message: string): void {
  if (getStderrTarget() === "terminal") {
    getUI().info(message);
  }
}

export async function runBatch<T>({
  verb,
  noun,
  keyField,
  items,
  dryRun,
  operations,
  scrubber,
  verbose,
  handle,
}: {
  verb: BatchVerb;
  noun: Noun;
  /** Set for records without an `id`; see `CrudResource.keyField`. */
  keyField?: string;
  /** Read in full, or streamed from stdin, where a malformed record stops the run. */
  items: BatchItem<T>[] | AsyncIterable<BatchItem<T> | MalformedItem>;
  dryRun: boolean;
  /** For the values a field accepts, next to a 422 on that field. */
  operations?: Pick<CrudOperations, "allowedValues">;
  scrubber: SecretScrubber;
  verbose: boolean;
  /** Several lines for a write that takes other records with it, such as a folder's delete. */
  handle: (item: BatchItem<T>, context: BatchContext) => Promise<ResultLine | ResultLine[]>;
}): Promise<void> {
  const logger = getLogger();
  const writer = createResultWriter(resultColumns(keyField));
  let done = 0;
  let skipped = 0;
  let failed = 0;
  let usageFailed = false;

  let total = 0;
  let stopped = false;
  let inputFailure: { error: unknown } | undefined;

  try {
    for await (const item of items) {
      total += 1;
      if ("error" in item) {
        // The input is wrong: exit 2, but earlier writes stand, so the summary still prints.
        failed += 1;
        reportError(usageError(item.error.message), { scrubber, verbose, line: item.line });
        stopped = true;
        break;
      }
      const write = async (result: ResultLine) => {
        // Result lines carry no field values beyond the resource's result fields, and
        // a diff marks a secret only as changed, so they are written unscrubbed.
        await writer.write(dryRun ? { ...result, _dry_run: true } : result);
        logger.info(`${noun.singular} ${result.action}`, {
          ...(keyField ? { [keyField]: result[keyField] } : { id: result.id }),
          dryRun,
          ...(result._reason && { reason: result._reason }),
        });
        if (result._skipped) {
          skipped += 1;
        } else {
          done += 1;
        }
      };
      const context: BatchContext = { write };
      try {
        for (const result of [await handle(item, context)].flat()) {
          await write(result);
        }
      } catch (maybeError) {
        failed += 1;
        const error = await withAllowedValues(maybeError, operations);
        reportError(error, {
          scrubber,
          verbose,
          line: item.line,
          id: context.id,
          name: context.name,
          keyField,
        });
        usageFailed ||= error.exitCode === EXIT_CODE_USAGE_ERROR;
        stopped = stopsBatch(error);
        if (stopped) {
          break;
        }
      }
    }
  } catch (maybeError) {
    // The input can't be read further. What was written still gets its result lines and summary.
    inputFailure = { error: maybeError };
    stopped = true;
  }
  await writer.end();
  // After a stop, streamed input stays unread: counting it would keep the command that writes it running.
  const unread = stopped && !Array.isArray(items);
  const unprocessed = Array.isArray(items) ? items.length - total : 0;

  const count = (n: number) => `${n} ${n === 1 ? noun.singular : noun.plural}`;
  const parts = [
    dryRun ? `Would ${verb} ${count(done)} (dry run)` : `${PAST_TENSE[verb]} ${count(done)}`,
    skipped > 0 && `skipped ${skipped}`,
    failed > 0 && `failed ${failed}`,
    unprocessed > 0 && `not processed ${unprocessed}`,
    unread && "stopped reading the input",
  ].filter(Boolean);
  // A usage error is about the call, not a record: a count of failed records misleads.
  if (!usageFailed) {
    announce(`${parts.join(", ")}.`);
  }

  getReporter().addSummary(`${verb}Results`, {
    // Per result line, as `succeeded` counts them: a folder's delete has one for each story in it.
    total: done + skipped + failed + unprocessed,
    succeeded: done,
    skipped,
    failed,
    ...(!unread && { unprocessed }),
  });
  if (inputFailure) {
    throw inputFailure.error;
  }
  getReporter().finalize();
}
