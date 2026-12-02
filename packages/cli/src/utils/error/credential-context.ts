import type { RegionCode } from "../../constants";

/** `asset_token` is a Content Delivery API asset token passed with `--asset-token`. */
export type CredentialKind = "oauth" | "pat" | "asset_token" | "unknown";

/**
 * The active credential, pushed in by `program.ts`'s preAction hook so the error
 * layer can tailor remedies without importing `session.ts` (which would create an
 * import cycle through the `utils` barrel).
 *
 * `kind` stays `"unknown"` until a session is initialized. That is deliberate:
 * during `storyblok login` there is no session yet, and the login actions must keep
 * their own messages.
 */
export type CredentialContext = {
  kind: CredentialKind;
  /** Spaces the grant is restricted to, when known. Empty or absent means unrestricted. */
  spaces?: { id: number; region: string }[];
  /** The space the current command targets, when one was resolved. */
  space?: string | number;
  /** The personal access token comes from `STORYBLOK_TOKEN`, which `storyblok logout` cannot clear. */
  fromEnvironment?: boolean;
  /** The session's token or token provider, which a failed request is matched against. */
  credential?: unknown;
  /** The region the session logged in to, so a remedy can name the login command exactly. */
  region?: RegionCode;
};

const UNKNOWN_CONTEXT: CredentialContext = { kind: "unknown" };

let currentContext: CredentialContext = UNKNOWN_CONTEXT;

export function setCredentialContext(context: CredentialContext): void {
  currentContext = context;
}

export function getCredentialContext(): CredentialContext {
  return currentContext;
}

export function resetCredentialContext(): void {
  currentContext = UNKNOWN_CONTEXT;
}

const requestCredentials = new WeakMap<object, unknown>();

/**
 * Remembers the credential a failed request was made with. Pass both the error and the
 * response: some callers rebuild the error from the response before reporting it.
 */
export function recordRequestCredential(credential: unknown, ...failures: unknown[]): void {
  for (const failure of failures) {
    if (typeof failure === "object" && failure !== null) {
      requestCredentials.set(failure, credential);
    }
  }
}

/**
 * The session's context when the failed request was made with the session's credential.
 * Any other request, such as a `login --token` check or a Content Delivery API call, gets
 * `unknown`, so it is never told to fix a session credential that did not make it.
 */
export function getRequestCredentialContext(failure: unknown): CredentialContext {
  const response =
    typeof failure === "object" && failure !== null && "response" in failure
      ? failure.response
      : undefined;
  const credential = lookupRequestCredential(failure) ?? lookupRequestCredential(response);
  return credential !== undefined && credential === currentContext.credential
    ? currentContext
    : UNKNOWN_CONTEXT;
}

function lookupRequestCredential(failure: unknown): unknown {
  return typeof failure === "object" && failure !== null
    ? requestCredentials.get(failure)
    : undefined;
}

const requestPaths = new WeakMap<object, string>();

/** Remembers the URL path of a failed request, keyed like `recordRequestCredential`. */
export function recordRequestPath(path: string, ...failures: unknown[]): void {
  for (const failure of failures) {
    if (typeof failure === "object" && failure !== null) {
      requestPaths.set(failure, path);
    }
  }
}

export function getRequestPath(failure: unknown): string | undefined {
  if (typeof failure !== "object" || failure === null) {
    return undefined;
  }
  const response = "response" in failure ? failure.response : undefined;
  return (
    requestPaths.get(failure) ??
    (typeof response === "object" && response !== null ? requestPaths.get(response) : undefined)
  );
}
