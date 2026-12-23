import { ClientError } from "@storyblok/management-api-client";
import { getLogger } from "../logger/logger";
import { recordTelemetryError } from "../telemetry/run";
import { getStderrTarget, getUI, sanitize } from "../ui";
import { EXIT_CODE_RUNTIME_ERROR, EXIT_CODE_USAGE_ERROR } from "../../utils/error/exit-code";
import { toError } from "../../utils/error/error";
import { getCredentialContext } from "../../utils/error/credential-context";
import { matchCredentialError } from "../../utils/error/credential-hint";
import { isRecord } from "../../utils/object";
import type { SecretScrubber } from "./redact";

// How a CRUD command reports an error: JSON on stderr when a program reads it,
// the usual human-readable error on a terminal, the same split stdout makes
// between JSONL and a table. JSON error lines are part of the pipe contract, so
// this stays apart from `utils/error` (ADR-0035).

export type ErrorDetails = Record<string, unknown>;

/** Per field, the values the API accepts. */
export type AllowedValues = Record<string, string[]>;

export type ErrorLine = {
  error: string;
  status?: number;
  /** The API's own error body, as it sent it. */
  details?: ErrorDetails;
  allowed_values?: AllowedValues;
  /** The line on stdin the failing record starts on, counted from 1. */
  line?: number;
  id?: number;
  name?: string;
  /** With `--verbose`, the stack of the error that caused this one. */
  stack?: string;
  /** For a record without an `id`, its key field in place of `name`, such as `code`. */
  [keyField: string]: unknown;
};

type CrudErrorOptions = {
  exitCode?: number;
  status?: number;
  details?: ErrorDetails;
  allowedValues?: AllowedValues;
  /** Every further request would fail the same way, so a batch stops. */
  stopsBatch?: boolean;
  cause?: unknown;
  /** Not an API or usage error but a fault in the CLI: its stack is logged. */
  unexpected?: boolean;
  /** The command was called wrong, and its help shows how to call it. */
  usage?: boolean;
  notLoggedIn?: boolean;
};

export class CrudError extends Error {
  readonly exitCode: number;
  readonly status?: number;
  readonly details?: ErrorDetails;
  readonly allowedValues?: AllowedValues;
  readonly stopsBatch: boolean;
  readonly unexpected: boolean;
  readonly usage: boolean;
  readonly notLoggedIn: boolean;

  constructor(message: string, options: CrudErrorOptions = {}) {
    super(message, { cause: options.cause });
    this.name = "CrudError";
    this.exitCode = options.exitCode ?? EXIT_CODE_RUNTIME_ERROR;
    this.status = options.status;
    this.details = options.details;
    this.allowedValues = options.allowedValues;
    this.stopsBatch = options.stopsBatch ?? false;
    this.unexpected = options.unexpected ?? false;
    this.usage = options.usage ?? false;
    this.notLoggedIn = options.notLoggedIn ?? false;
  }

  withAllowedValues(allowedValues: AllowedValues): CrudError {
    const { exitCode, status, details, stopsBatch, cause, unexpected, usage, notLoggedIn } = this;
    return new CrudError(this.message, {
      exitCode,
      status,
      details,
      stopsBatch,
      allowedValues,
      cause,
      unexpected,
      usage,
      notLoggedIn,
    });
  }
}

/** An error the caller fixes by changing how the command is called. Exit 2. */
export function usageError(message: string, details?: ErrorDetails): CrudError {
  return new CrudError(message, { exitCode: EXIT_CODE_USAGE_ERROR, details, usage: true });
}

/** The access token is rejected, or the API is out of reach: every further request would fail the same way. */
export function stopsBatch(error: CrudError): boolean {
  return error.stopsBatch || error.status === 401 || error.status === 403;
}

/** How `fetch` and the client's timeout fail when no response arrives. */
function isNetworkFailure(error: unknown): error is Error {
  return (
    (error instanceof TypeError && error.message === "fetch failed") ||
    (error instanceof Error && error.name === "TimeoutError")
  );
}

function unreachable(error: Error): CrudError {
  const cause = error.cause instanceof Error ? `: ${error.cause.message}` : "";
  return new CrudError(`Could not reach the Management API (${error.message}${cause}).`, {
    stopsBatch: true,
    cause: error,
  });
}

/**
 * Turns anything a request threw into a {@link CrudError}. A 422 body,
 * `{ <field>: [messages] }`, becomes `details` as the API sent it.
 */
export function toCrudError(maybeError: unknown): CrudError {
  if (maybeError instanceof CrudError) {
    return maybeError;
  }
  if (isNetworkFailure(maybeError)) {
    return unreachable(maybeError);
  }
  if (maybeError instanceof ClientError) {
    const { status, statusText, data } = maybeError.response;
    if (status === 0) {
      return unreachable(maybeError);
    }
    const details = isRecord(data) ? data : undefined;
    const message =
      matchCredentialError(status, data, getCredentialContext()) ??
      (status === 401
        ? "The Management API rejected the access token. Run `storyblok login` again."
        : status === 403
          ? "The access token has no permission for this space or action."
          : status === 404
            ? "Not found: check the space ID and the target, and that the access token can see them."
            : status === 422
              ? "The Management API rejected the request."
              : `The Management API responded with ${status} ${statusText}.`.replace(/ \.$/, "."));
    return new CrudError(message, { status, details, cause: maybeError });
  }
  const error = toError(maybeError);
  return new CrudError(error.message, { cause: error, unexpected: true });
}

type ErrorContext = { line?: number; id?: number; name?: string };

function stackOf(error: CrudError): string | undefined {
  return error.cause instanceof Error ? error.cause.stack : error.stack;
}

/** A record without an `id` is named by its key field, as its result lines name it. */
function identify({ name, ...context }: ErrorContext, keyField: string | undefined) {
  if (name === undefined) {
    return context;
  }
  return keyField ? { ...context, [keyField]: name } : { ...context, name };
}

function toErrorLine(
  error: CrudError,
  context: ErrorContext,
  { verbose, keyField }: { verbose: boolean; keyField?: string },
): ErrorLine {
  const stack = verbose ? stackOf(error) : undefined;
  return {
    error: error.message,
    ...(error.status !== undefined && { status: error.status }),
    ...(error.details !== undefined && { details: error.details }),
    ...(error.allowedValues !== undefined && { allowed_values: error.allowedValues }),
    ...identify(context, keyField),
    ...(stack !== undefined && { stack }),
  };
}

/** Error text can carry input values, such as an invalid action from a piped file. */
function printHuman(errorLine: ErrorLine, label: unknown): void {
  const ui = getUI();
  const where = [
    errorLine.line !== undefined && `line ${errorLine.line}`,
    errorLine.id !== undefined && `ID ${errorLine.id}`,
    typeof label === "string" && `"${sanitize(label)}"`,
  ].filter(Boolean);
  const message = sanitize(errorLine.error);
  ui.error(where.length > 0 ? `${message} (${where.join(", ")})` : message);
  // Straight to stderr: `ui.log` is off with `--no-ui-enabled`, and the details
  // are part of the error.
  for (const [field, value] of Object.entries(errorLine.details ?? {})) {
    const text = Array.isArray(value) ? value.join(", ") : JSON.stringify(value);
    console.error(`  ${sanitize(field)}: ${sanitize(text)}`);
  }
  for (const [field, values] of Object.entries(errorLine.allowed_values ?? {})) {
    console.error(`  ${sanitize(field)} accepts: ${sanitize(values.join(", "))}`);
  }
  if (errorLine.stack) {
    console.error(errorLine.stack.split("\n").map(sanitize).join("\n"));
  }
}

/**
 * Reports one error on stderr and in the log, scrubbed of every secret value
 * the run has seen, and raises the exit code to the error's.
 */
export function reportError(
  maybeError: unknown,
  {
    scrubber,
    verbose = false,
    hint,
    keyField,
    ...context
  }: ErrorContext & {
    scrubber?: SecretScrubber;
    verbose?: boolean;
    /** Set for records without an `id`; see `CrudResource.keyField`. */
    keyField?: string;
    /** Printed after a usage error on a terminal, such as where to find the command's help. */
    hint?: string;
  } = {},
): void {
  recordTelemetryError(maybeError);
  const error = toCrudError(maybeError);
  const errorLine = toErrorLine(error, context, { verbose, keyField });
  const scrub = <T>(value: T): T => (scrubber ? scrubber.scrubValue(value) : value);
  const safe = scrub(errorLine);
  const label = keyField ? safe[keyField] : safe.name;

  if (getStderrTarget() === "terminal") {
    printHuman(safe, label);
    if (hint && error.usage) {
      console.error(hint);
    }
  } else {
    console.error(JSON.stringify(safe));
  }
  const loggedStack = error.unexpected ? stackOf(error) : undefined;
  getLogger().error(safe.error, {
    status: safe.status,
    line: safe.line,
    id: safe.id,
    ...(keyField ? { [keyField]: label } : { name: safe.name }),
    details: safe.details && JSON.stringify(safe.details),
    allowedValues: safe.allowed_values && JSON.stringify(safe.allowed_values),
    stack: loggedStack && scrub(loggedStack),
  });

  if (Number(process.exitCode ?? 0) < error.exitCode) {
    process.exitCode = error.exitCode;
  }
}
