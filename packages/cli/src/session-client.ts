import { getMapiClient } from "./api";
import type { RegionCode } from "./constants";
import type { SessionState } from "./session";

/**
 * Points the shared management API client at the session's credential. Call it again when
 * the session changes mid-command, e.g. after a login prompt.
 */
export function configureMapiClientForSession(
  state: SessionState,
  fallbackRegion?: RegionCode,
): void {
  if (state.authType === "oauth" && state.oauthTokenProvider) {
    getMapiClient({ oauthToken: state.oauthTokenProvider, region: state.region });
  } else if (state.password) {
    getMapiClient({
      personalAccessToken: state.password,
      region: state.region ?? fallbackRegion,
    });
  }
}
