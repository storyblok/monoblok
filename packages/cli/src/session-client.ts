import { getMapiClient } from "./api";
import type { RegionCode } from "./constants";
import { createOAuthTokenProvider } from "./lib/oauth/token-provider";
import type { SessionState } from "./session";

/**
 * Points the shared management API client at the session's current credential. Call it
 * again whenever the session changes mid-command, e.g. after a login prompt: an OAuth
 * token provider is bound to one region and would otherwise refresh the previous session.
 */
export function configureMapiClientForSession(
  state: SessionState,
  fallbackRegion?: RegionCode,
): void {
  if (state.authType === "oauth" && state.region) {
    // A provider rather than a token string: access tokens live 15 minutes, so a
    // command that runs longer refreshes mid-run instead of 401ing. Commands that
    // need no auth never call it, so they never pay for a refresh.
    state.oauthTokenProvider = createOAuthTokenProvider(state.region, state);
    getMapiClient({ oauthToken: state.oauthTokenProvider, region: state.region });
  } else if (state.password) {
    getMapiClient({
      personalAccessToken: state.password,
      region: state.region ?? fallbackRegion,
    });
  }
}
