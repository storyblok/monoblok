import type { RegionCode } from "../../constants";
import { managementApiRegions } from "../../constants";
import { CommandError } from "../../utils";
import { customFetch, FetchError } from "../../utils/fetch";
import { OAUTH_REQUEST_TIMEOUT_MS, resolveOAuthClient } from "./constants";
import { toPrintable } from "./printable";
import { logInAgain, oauthRequestError } from "./request-error";
import type { OAuthTokens } from "./store";

// The RFC 6749 §5.2 codes. Storyblok answers with one only when it refuses the grant itself;
// any other failure is temporary.
const OAUTH_ERROR_CODES = new Set([
  "invalid_request",
  "invalid_client",
  "invalid_grant",
  "unauthorized_client",
  "unsupported_grant_type",
  "invalid_scope",
]);

/** Storyblok refused a token request, so retrying it cannot succeed. */
export class TokenRequestRefusedError extends CommandError {
  constructor(
    message: string,
    readonly reason: string,
  ) {
    super(message);
  }
}

const describeRefusal = (data: Record<string, unknown> | null | undefined): string | undefined => {
  if (typeof data?.error !== "string" || !OAUTH_ERROR_CODES.has(data.error)) {
    return undefined;
  }
  return typeof data.error_description === "string"
    ? `${data.error}: ${toPrintable(data.error_description)}`
    : data.error;
};

/**
 * Requests tokens from the token endpoint, which lives at the API root rather than under
 * `/v1`. Throws `TokenRequestRefusedError` when Storyblok refuses the grant.
 */
export const exchangeToken = async (
  region: RegionCode,
  grant: Record<string, string>,
): Promise<OAuthTokens> => {
  const action =
    grant.grant_type === "refresh_token" ? "renew the OAuth login" : "complete the login";
  const { client_id, client_secret } = resolveOAuthClient();
  let data: Record<string, unknown>;
  try {
    data = await customFetch<Record<string, unknown>>(
      `https://${managementApiRegions[region]}/oauth/token`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ ...grant, client_id, client_secret }).toString(),
        signal: AbortSignal.timeout(OAUTH_REQUEST_TIMEOUT_MS),
      },
    );
  } catch (error) {
    if (!(error instanceof FetchError)) {
      throw error;
    }
    const refusal = describeRefusal(error.response.data);
    const { message } = oauthRequestError({
      action,
      status: error.response.status,
      cause: error.message,
      refusal,
      remedy: logInAgain(region),
    });
    throw refusal ? new TokenRequestRefusedError(message, refusal) : new CommandError(message);
  }

  if (typeof data.access_token !== "string" || typeof data.expires_in !== "number") {
    throw oauthRequestError({ action, status: 200 });
  }
  return {
    access_token: data.access_token,
    refresh_token: typeof data.refresh_token === "string" ? data.refresh_token : undefined,
    expires_at: new Date(Date.now() + data.expires_in * 1000).toISOString(),
  };
};

// Revocation is best effort, so a stalled endpoint must not hold up the local logout.
const REVOKE_TIMEOUT_MS = 10_000;

/**
 * Revokes a token (RFC 7009). Revoking the refresh token ends the whole grant. Uses a raw
 * fetch because a successful revocation has an empty body, which `customFetch` rejects.
 * @returns Why the revocation failed, or nothing when it succeeded.
 */
export const revokeToken = async (
  region: RegionCode,
  token: string,
): Promise<string | undefined> => {
  let response: Response;
  try {
    response = await fetch(`https://${managementApiRegions[region]}/oauth/revoke`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token, ...resolveOAuthClient() }).toString(),
      signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
    });
  } catch (error) {
    return `Storyblok could not be reached (${toPrintable((error as Error).message)})`;
  }
  return response.ok ? undefined : `Storyblok answered with HTTP ${response.status}`;
};
