import type { RegionCode } from "../../constants";
import { managementApiRegions } from "../../constants";
import { CommandError } from "../../utils";
import { customFetch, FetchError } from "../../utils/fetch";
import { logInAgain, oauthRequestError } from "./request-error";

export interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope?: string;
}

// An OAuth error response (RFC 6749 §5.2) names the reason in `error` and explains it in
// `error_description`.
const describeOAuthError = (
  data: Record<string, unknown> | null | undefined,
): string | undefined => {
  if (typeof data?.error !== "string") {
    return undefined;
  }
  return typeof data.error_description === "string"
    ? `${data.error}: ${data.error_description}`
    : data.error;
};

export const exchangeToken = async (
  region: RegionCode,
  params: Record<string, string>,
): Promise<TokenResponse> => {
  const action =
    params.grant_type === "refresh_token" ? "renew the OAuth session" : "complete the login";
  // The token endpoint lives at the API root, not under `/v1`, so build the URL
  // from the region host directly rather than via `getStoryblokUrl`.
  let raw: Record<string, unknown>;
  try {
    const { perPage, total, ...data } = await customFetch<Record<string, unknown>>(
      `https://${managementApiRegions[region]}/oauth/token`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(params).toString(),
      },
    );
    raw = data;
  } catch (error) {
    if (error instanceof FetchError) {
      throw oauthRequestError({
        action,
        status: error.response.status,
        cause: error.message,
        reason: describeOAuthError(error.response.data),
        remedy: logInAgain(region),
      });
    }
    throw error;
  }

  if (typeof raw.access_token !== "string" || typeof raw.expires_in !== "number") {
    throw new CommandError(
      `Storyblok sent a response without the expected tokens when asked to ${action}. ${logInAgain(region)}`,
    );
  }

  return {
    access_token: raw.access_token,
    refresh_token: typeof raw.refresh_token === "string" ? raw.refresh_token : undefined,
    expires_in: raw.expires_in,
    scope: typeof raw.scope === "string" ? raw.scope : undefined,
  };
};

// Revokes a token server-side (RFC 7009). Revoking the refresh token invalidates the
// whole grant, so a logged-out session can no longer mint new tokens. Like the token
// endpoint, `/oauth/revoke` lives at the API root rather than under `/v1`.
// Uses a raw fetch rather than `customFetch`: a successful revocation returns `200` with
// an empty body (RFC 7009 §2.2), which `customFetch` would reject
// as a non-JSON response.
// Revocation is best effort, so a stalled endpoint must not hold up the local logout.
const REVOKE_TIMEOUT_MS = 10_000;

export const revokeToken = async (
  region: RegionCode,
  token: string,
  client: { client_id: string; client_secret: string },
): Promise<void> => {
  const action = "revoke the OAuth session";
  let response: Response;
  try {
    response = await fetch(`https://${managementApiRegions[region]}/oauth/revoke`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        token,
        client_id: client.client_id,
        client_secret: client.client_secret,
      }).toString(),
      signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
    });
  } catch (error) {
    throw oauthRequestError({ action, status: 0, cause: (error as Error).message });
  }
  if (!response.ok) {
    throw oauthRequestError({ action, status: response.status });
  }
};
