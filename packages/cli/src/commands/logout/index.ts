import { getCredentials, removeAllCredentials } from "../../creds";
import { colorPalette, commands } from "../../constants";
import { getProgram } from "../../program";
import { handleError } from "../../utils";
import { session } from "../../session";
import { getUI } from "../../lib/ui";
import { deleteOAuthSession, hasOAuthSession, readOAuthSession } from "../../lib/oauth/store";
import { revokeToken } from "../../lib/oauth/token-endpoint";

const program = getProgram(); // Get the shared singleton instance

const listFormat = new Intl.ListFormat("en", { type: "conjunction" });

// Logout removes only the credential the CLI uses, and environment variables can't be
// removed at all, so name whatever still logs the CLI in.
const describeRemainingLogins = async (envLogin: boolean): Promise<string | undefined> => {
  const remaining: string[] = [];
  const steps: string[] = [];
  if (envLogin) {
    remaining.push("the `STORYBLOK_LOGIN`/`STORYBLOK_TOKEN` environment variables");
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
const revokeOAuthLogin = async (): Promise<void> => {
  const oauthSession = await readOAuthSession();
  if (!oauthSession) {
    return;
  }
  const { region, tokens } = oauthSession;
  try {
    await revokeToken(region, tokens.refresh_token ?? tokens.access_token);
  } catch (error) {
    getUI().warn(`Could not revoke the OAuth login in Storyblok: ${(error as Error).message}`);
  }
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
      if (state.authType === "oauth") {
        await revokeOAuthLogin();
        await deleteOAuthSession();
      } else {
        await removeAllCredentials();
      }

      const remaining = await describeRemainingLogins(Boolean(state.envLogin));
      if (remaining) {
        ui.warn(remaining);
      } else {
        ui.ok(`Successfully logged out.`, true);
      }
      ui.br();
    } catch (error) {
      handleError(error as Error, verbose);
    }
    ui.br();
  });
