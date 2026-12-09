import type { StrataErrorResponse } from "./generated/capi/types.gen";

/**
 * Common shape of error bodies returned by the Storyblok Content Delivery API.
 *
 * Most error responses include an `error` or `message` field with a
 * human-readable description.
 */
export interface ApiErrorBody {
  /**
   * A message string on most endpoints. Strata endpoints send an object instead,
   * with a fixed `code` to check.
   */
  error?: string | StrataErrorResponse["error"];
  message?: string;
  [key: string]: unknown;
}

/**
 * Structured error surfaced by the Content API client for a failed request.
 *
 * For an HTTP error response, it's thrown when `throwOnError: true` and otherwise
 * returned as `result.error`. A transport failure (no HTTP response at all — a timeout,
 * an abort, a DNS failure) is thrown as its original error instead when
 * `throwOnError: true`, so its identity survives; it's only wrapped here, with
 * `response.status` 0, when it resolves as `result.error`, to keep that field's type
 * accurate.
 */
export class ClientError extends Error {
  readonly response: { status: number; statusText: string; data: ApiErrorBody | undefined };
  /**
   * The underlying error, when this `ClientError` wraps one rather than an HTTP
   * response. Not set for ordinary HTTP error responses: their failure detail already
   * lives in `response.data`, and `error` there is the parsed body, not a cause.
   * `Error`'s own `cause` constructor option isn't available at this package's `lib`
   * target, so this is declared and assigned as a plain own field instead.
   */
  readonly cause?: unknown;

  constructor(
    message: string,
    options: { status: number; statusText: string; data: unknown; cause?: unknown },
  ) {
    super(message);
    this.name = "ClientError";
    this.cause = options.cause;
    this.response = {
      status: options.status,
      statusText: options.statusText,
      data: options.data as ApiErrorBody | undefined,
    };
  }
}

/**
 * Why a page of a pagination walk failed:
 * - `request`: the request failed or was aborted. `response` and `cause` hold the HTTP or
 *   transport error.
 * - `invalid-response`: the API answered, but not with a page of items.
 * - `snapshot-changed`: the page came from a different `cv`, so its offsets don't line up with
 *   the walk's earlier pages.
 */
export type PaginationFailureReason = "request" | "invalid-response" | "snapshot-changed";

/**
 * A failed page of a pagination walk. `iterate()` throws it, and `pages()` yields it as `error`
 * or, with `throwOnError`, throws it. Unlike `list()` with `throwOnError`, transport failures
 * (timeouts, network errors) and a failing cache provider are wrapped too, with `response.status`
 * 0 and the original error in `cause.cause`, so they keep the resume point:
 * `iterate({ query: { ...query, page: error.resumePage, cv: error.cv } })`. Aborting the walk's
 * `signal` makes `iterate()` and `pages()` with `throwOnError` throw the abort reason instead.
 */
export class PaginationError extends ClientError {
  readonly reason: PaginationFailureReason;
  /** The page that failed. */
  readonly page: number;
  /**
   * The page a new walk resumes from: the failed page, or after `snapshot-changed` the page
   * that restarts the walk.
   */
  readonly resumePage: number;
  /**
   * The snapshot a new walk resumes in, if any. After `snapshot-changed`, the new snapshot the
   * failed page came from.
   */
  readonly cv?: number;

  constructor(
    message: string,
    options: {
      reason: PaginationFailureReason;
      page: number;
      resumePage: number;
      cv?: number;
      response: ClientError["response"];
      cause?: unknown;
    },
  ) {
    super(message, { ...options.response, cause: options.cause });
    this.name = "PaginationError";
    this.reason = options.reason;
    this.page = options.page;
    this.resumePage = options.resumePage;
    this.cv = options.cv;
  }
}
