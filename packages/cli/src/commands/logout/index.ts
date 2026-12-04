import { getCredentials, removeAllCredentials } from "../../creds";
import { colorPalette, commands } from "../../constants";
import { getProgram } from "../../program";
import { handleError } from "../../utils";
import { session } from "../../session";
import { getUI } from "../../lib/ui";
import type { OAuthSession } from "../../lib/oauth/store";
import { deleteOAuthSession, hasOAuthSession } from "../../lib/oauth/store";
import { revokeToken } from "../../lib/oauth/token-endpoint";

const program = getProgram(); // Get the shared singleton instance

const listFormat = new Intl.ListFormat("en", { type: "conjunction" });

// Logout removes only the credential the CLI uses, and environment variables can't be
// removed at all, so name whatever still logs the CLI in.
const describeRemainingLogins = async (envLogin: boolean): Promise<string | undefined> => {
  const remaining: string[] = [];
  const steps: string[] = [];
  if (envLogin) {
    remaining.push(
      "the `STORYBLOK_LOGIN`, `STORYBLOK_TOKEN` and `STORYBLOK_REGION` environment variables",
    );
    steps.push("unset those variables");
  }
  const hasPat = Boolean(await getCredentials());
  if (hasPat) {
    remaining.push("a personal access token");
  }
  const hasOAuth = await hasOAuthSession();
  if (hasOAuth) {
    remaining.push("an OAuth login");
  }
  if (hasPat || hasOAuth) {
    steps.push("run `storyblok logout` again");
  }
  if (remaining.length === 0) {
    return undefined;
  }
  const remedy = listFormat.format(steps);
  return `The CLI is still logged in with ${listFormat.format(remaining)}. ${remedy[0].toUpperCase()}${remedy.slice(1)} to log out completely.`;
};

// Revoking ends the grant in Storyblok, so copies of the tokens stop working too. It is best
// effort: the local logout goes ahead either way.
// Returns why revoking failed, if it did.
const revokeOAuthLogin = async (
  oauthSession: OAuthSession | undefined,
): Promise<string | undefined> => {
  if (!oauthSession) {
    return undefined;
  }
  const { region, tokens } = oauthSession;
  return revokeToken(region, tokens.refresh_token ?? tokens.access_token);
};

export const logoutCommand = program
  .command(commands.LOGOUT)
  .description("Logout from the Storyblok CLI")
  .action(async () => {
    const ui = getUI();
    ui.title(`${commands.LOGOUT}`, colorPalette.LOGOUT);

    const verbose = program.opts().verbose;
    try {
      const { state } = session();
      if (!state.isLoggedIn) {
        ui.warn(`You are already logged out. If you want to login, please use the login command.`);
        ui.br();
        return;
      }
      let revokeFailure: string | undefined;
      if (state.authType === "oauth") {
        revokeFailure = await deleteOAuthSession(revokeOAuthLogin);
      } else {
        await removeAllCredentials();
      }

      if (revokeFailure) {
        ui.warn(
          `Removed the OAuth login from the CLI, but could not revoke it in Storyblok: ${revokeFailure}. The login stays active in Storyblok.`,
        );
      }
      const remaining = await describeRemainingLogins(Boolean(state.envLogin));
      if (remaining) {
        ui.warn(remaining);
      } else if (!revokeFailure) {
        ui.ok(`Successfully logged out.`, true);
      }
      ui.br();
    } catch (error) {
      handleError(error as Error, verbose);
    }
    ui.br();
  });
