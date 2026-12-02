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

/** A credential the management API client can authenticate with. */
export type ApiCredential =
  | { personalAccessToken: string }
  | { oauthToken: NonNullable<SessionState["oauthTokenProvider"]> };

export function sessionCredential(state: SessionState): ApiCredential | undefined {
  if (state.authType === "oauth" && state.oauthTokenProvider) {
    return { oauthToken: state.oauthTokenProvider };
  }
  if (state.password) {
    return { personalAccessToken: state.password };
  }
  return undefined;
}

/**
 * Check if user is authenticated and handle error if not
 * @param state - Session state object
 * @param verbose - Whether to show verbose error output
 * @returns true if authenticated, false if not (and error is handled)
 */
export function requireAuthentication(
  state: SessionState,
  verbose = false,
): state is AuthenticatedSessionState {
  const hasCredential =
    Boolean(state.password) || (state.authType === "oauth" && Boolean(state.oauthTokenProvider));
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
