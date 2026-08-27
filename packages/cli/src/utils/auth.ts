import { colorPalette } from "../constants";
import type { SessionState } from "../session";
import { handleError, NotLoggedInError } from "./error";
import chalk from "chalk";

type AuthenticatedSessionState = SessionState & {
  isLoggedIn: true;
  region: NonNullable<SessionState["region"]>;
};

/** What a command says when nobody is logged in; `highlight` styles the commands. */
export function notLoggedInMessage(
  highlight: (command: string) => string = (command) => command,
): string {
  return `You are currently not logged in. Please run ${highlight("storyblok login")} to authenticate, or ${highlight("storyblok signup")} to sign up.`;
}

/**
 * A credential the management API client can authenticate with: a Personal Access
 * Token (PAT session) or an OAuth access token (OAuth session).
 */
export type ApiCredential =
  | { personalAccessToken: string }
  | { oauthToken: string | (() => Promise<string>) };

/**
 * Resolve the API credential for the current session, preferring an OAuth access
 * token when the session is OAuth-based and falling back to the PAT password.
 * @param state - Session state object
 * @returns the credential, or undefined when the session has neither
 */
export function sessionCredential(state: SessionState): ApiCredential | undefined {
  // The provider keeps a long command authenticated; the stored token is the fallback
  // for call sites reached before the program wired the session up.
  const oauthToken = state.oauthTokenProvider ?? state.oauthAccessToken;
  if (state.authType === "oauth" && oauthToken) {
    return { oauthToken };
  }
  if (state.password) {
    return { personalAccessToken: state.password };
  }
  return undefined;
}

/**
 * Check if user is authenticated and handle error if not.
 * Accepts both PAT sessions (password) and OAuth sessions (access token).
 * @param state - Session state object
 * @param verbose - Whether to show verbose error output
 * @returns true if authenticated, false if not (and error is handled)
 */
export function requireAuthentication(
  state: SessionState,
  verbose = false,
): state is AuthenticatedSessionState {
  const hasCredential =
    Boolean(state.password) || (state.authType === "oauth" && Boolean(state.oauthAccessToken));
  if (!state.isLoggedIn || !hasCredential || !state.region) {
    handleError(
      new NotLoggedInError(
        notLoggedInMessage((command) => chalk.hex(colorPalette.PRIMARY)(command)),
      ),
      verbose,
    );
    return false;
  }
  return true;
}
