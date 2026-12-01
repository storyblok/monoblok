import type { TokenProviderContext } from "@storyblok/management-api-client";
import type { RegionCode } from "../../constants";
import { CommandError } from "../../utils";
import { getLogger } from "../logger/logger";
import { getUI } from "../ui";
import { isExpiringSoon } from "./expiry";
import { noRefreshTokenError, OAuthSessionExpiredError, refreshOAuthTokens } from "./refresh";
import { getOAuthEntry } from "./store";
import type { OAuthTokens } from "./store";

// Two windows, so a long-running command never stalls on a refresh it could have done
// earlier: inside the background window the cached token is still served while a refresh
// runs, and only inside the blocking window does a request wait for the new token.
const BLOCKING_REFRESH_SKEW_MS = 60_000;
const BACKGROUND_REFRESH_SKEW_MS = 180_000;

export interface OAuthTokenState {
  oauthAccessToken?: string;
  oauthExpiresAt?: string;
}

/**
 * Builds the credential the management API client calls before every request, so a
 * token that expires mid-command is refreshed without recreating the client. Refreshed
 * tokens are written back to `state`.
 */
export const createOAuthTokenProvider = (
  region: RegionCode,
  state: OAuthTokenState,
): ((context?: TokenProviderContext) => Promise<string>) => {
  let backgroundRefresh: Promise<void> | undefined;
  let reportedRefreshFailure = false;

  const apply = (tokens: OAuthTokens): void => {
    state.oauthAccessToken = tokens.access_token;
    state.oauthExpiresAt = tokens.expires_at;
  };

  const refreshInBackground = (): void => {
    if (backgroundRefresh) {
      return;
    }
    backgroundRefresh = refreshOAuthTokens(region, { refreshWithinMs: BACKGROUND_REFRESH_SKEW_MS })
      .then(apply)
      .catch((error: Error) => {
        // Nothing to surface yet: the token still works. Once it enters the blocking
        // window the next request retries the refresh and reports the failure there.
        getLogger().warn("Background OAuth token refresh failed", { message: error.message });
      })
      .finally(() => {
        backgroundRefresh = undefined;
      });
  };

  // Commands differ in how much of a failed request they report, and some only count it
  // as a failed item. Say it once here so a dead session is never silent.
  const reportRefreshFailure = (error: unknown): void => {
    if (!reportedRefreshFailure) {
      reportedRefreshFailure = true;
      getUI().warn((error as Error).message);
    }
  };

  // A token can be revoked before it expires: refreshing rotates the refresh token and
  // revokes the access token it replaces, so another CLI process sharing the session can
  // invalidate the one this process holds.
  const renewRejectedToken = async (rejectedToken: string): Promise<string> => {
    try {
      const tokens = await refreshOAuthTokens(region, {
        refreshWithinMs: BLOCKING_REFRESH_SKEW_MS,
        rejectedAccessToken: rejectedToken,
      });
      apply(tokens);
      return tokens.access_token;
    } catch (error) {
      reportRefreshFailure(error);
      throw error;
    }
  };

  // A login authorized without “Stay connected” has no refresh token. Its token is served
  // until it expires, without attempts at a refresh that cannot succeed.
  let hasRefreshToken: boolean | undefined;
  const canRefresh = async (): Promise<boolean> => {
    hasRefreshToken ??= Boolean((await getOAuthEntry(region)).tokens?.refresh_token);
    return hasRefreshToken;
  };

  return async ({ rejectedToken }: TokenProviderContext = {}): Promise<string> => {
    if (rejectedToken) {
      return renewRejectedToken(rejectedToken);
    }

    if (isExpiringSoon(state.oauthExpiresAt, BACKGROUND_REFRESH_SKEW_MS) && !(await canRefresh())) {
      if (state.oauthAccessToken && !isExpiringSoon(state.oauthExpiresAt, 0)) {
        return state.oauthAccessToken;
      }
      const error = noRefreshTokenError(region);
      reportRefreshFailure(error);
      throw error;
    }

    if (isExpiringSoon(state.oauthExpiresAt, BLOCKING_REFRESH_SKEW_MS)) {
      try {
        apply(await refreshOAuthTokens(region, { refreshWithinMs: BLOCKING_REFRESH_SKEW_MS }));
      } catch (error) {
        // A transient failure, e.g. a 5xx from the token endpoint, must not fail requests
        // the current token can still serve. The next request tries the refresh again.
        const currentToken = state.oauthAccessToken;
        const canServeCurrentToken =
          currentToken &&
          !(error instanceof OAuthSessionExpiredError) &&
          !isExpiringSoon(state.oauthExpiresAt, 0);
        if (canServeCurrentToken) {
          getLogger().warn("OAuth token refresh failed", { message: (error as Error).message });
          return currentToken;
        }
        reportRefreshFailure(error);
        throw error;
      }
    } else if (isExpiringSoon(state.oauthExpiresAt, BACKGROUND_REFRESH_SKEW_MS)) {
      refreshInBackground();
    }

    if (!state.oauthAccessToken) {
      throw new CommandError(
        `No OAuth access token available. Run \`storyblok logout\`, then \`storyblok login --oauth --region ${region}\`.`,
      );
    }
    return state.oauthAccessToken;
  };
};
