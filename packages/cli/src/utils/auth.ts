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
 * Resolve the API credential for the current session: the OAuth access token for an OAuth
 * session, otherwise the PAT.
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
 * Reports a not-logged-in error and returns false unless the session holds a PAT or an OAuth
 * access token.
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
