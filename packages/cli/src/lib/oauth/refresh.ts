import type { RegionCode } from "../../constants";
import {
  oauthPath,
  readCredentialsFile,
  withCredentialsLock,
  writeCredentialsFile,
} from "../../credentials-file";
import { CommandError } from "../../utils";
import { resolveOAuthClient } from "./client";
import { isExpiringSoon } from "./expiry";
import { applyOAuthEntry, readOAuthEntry } from "./store";
import type { OAuthTokens } from "./store";
import { exchangeToken } from "./token-endpoint";

export const computeExpiresAt = (expiresInSeconds: number, nowMs: number = Date.now()): string => {
  return new Date(nowMs + expiresInSeconds * 1000).toISOString();
};

const DEFAULT_REFRESH_WITHIN_MS = 120_000;

/** The session cannot be refreshed any more; only a new login recovers it. */
export class OAuthSessionExpiredError extends CommandError {}

/** The login was authorized without `offline_access`, so it ends with its access token. */
export const noRefreshTokenError = (region: RegionCode): OAuthSessionExpiredError =>
  new OAuthSessionExpiredError(
    'Your OAuth login has ended and cannot be renewed, because it was authorized without "Stay connected". ' +
      `Run \`storyblok logout\`, then \`storyblok login --oauth --region ${region}\`, and keep "Stay connected" selected.`,
  );

interface RefreshOptions {
  /** Refresh unless the stored token is valid for longer than this. */
  refreshWithinMs?: number;
  /** An access token the API rejected; refresh even if the stored one is that token. */
  rejectedAccessToken?: string;
}

// In-process single-flight: concurrent callers for the same region within one CLI
// process share one refresh, but different regions don't. Recovering from a rejected
// token must not join a plain refresh, which may hand back that same token.
const inFlight = new Map<string, Promise<OAuthTokens>>();

// A refresh token is single-use and rotates, so the whole read-exchange-persist cycle
// runs under the credentials lock: two processes refreshing at once would each present
// the same token, and the loser would take its `invalid_grant` for a dead login.
const doRefresh = async (
  region: RegionCode,
  { refreshWithinMs = DEFAULT_REFRESH_WITHIN_MS, rejectedAccessToken }: RefreshOptions,
): Promise<OAuthTokens> =>
  withCredentialsLock(async () => {
    const entry = readOAuthEntry(await readCredentialsFile(oauthPath()), region);

    // Another process may have refreshed while this one waited for the lock.
    if (
      entry.tokens &&
      entry.tokens.access_token !== rejectedAccessToken &&
      !isExpiringSoon(entry.tokens.expires_at, refreshWithinMs)
    ) {
      return entry.tokens;
    }

    const refreshToken = entry.tokens?.refresh_token;
    if (!refreshToken) {
      throw noRefreshTokenError(region);
    }

    const client = resolveOAuthClient();

    let response;
    try {
      response = await exchangeToken(region, {
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: client.client_id,
        client_secret: client.client_secret,
      });
    } catch (error) {
      // The refresh token rotates and is single-use; an invalid grant means the session is dead.
      if (error instanceof CommandError && /invalid_grant/.test(error.message)) {
        throw new OAuthSessionExpiredError(
          `Your OAuth login has expired or was revoked. Run \`storyblok logout\`, then \`storyblok login --oauth --region ${region}\`.`,
        );
      }
      throw error;
    }

    const tokens: OAuthTokens = {
      auth_type: "oauth",
      access_token: response.access_token,
      refresh_token: response.refresh_token ?? refreshToken,
      expires_at: computeExpiresAt(response.expires_in),
    };

    // Persist the rotated tokens BEFORE returning them for use. Re-read inside the lock
    // so another region's session written meanwhile is not overwritten.
    await writeCredentialsFile(
      applyOAuthEntry(await readCredentialsFile(oauthPath()), region, { tokens }),
      oauthPath(),
    );
    return tokens;
  }, oauthPath());

/**
 * Refreshes the region's OAuth tokens unless the stored ones can still be used, e.g.
 * because another process already refreshed them.
 */
export const refreshOAuthTokens = async (
  region: RegionCode,
  options: RefreshOptions = {},
): Promise<OAuthTokens> => {
  const key = `${region}:${options.rejectedAccessToken ?? ""}`;
  const pending = inFlight.get(key);
  if (pending) {
    return pending;
  }
  const promise = doRefresh(region, options).finally(() => {
    inFlight.delete(key);
  });
  inFlight.set(key, promise);
  return promise;
};
