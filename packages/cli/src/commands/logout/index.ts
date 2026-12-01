import { getCredentials, removeAllCredentials } from "../../creds";
import { colorPalette, commands } from "../../constants";
import { getProgram } from "../../program";
import { handleError } from "../../utils";
import { session } from "../../session";
import { getUI } from "../../lib/ui";
import { resolveOAuthClient } from "../../lib/oauth/client";
import { getOAuthEntry, getOAuthSessionRegions } from "../../lib/oauth/store";
import { revokeToken } from "../../lib/oauth/token-endpoint";

const program = getProgram(); // Get the shared singleton instance

const listFormat = new Intl.ListFormat("en", { type: "conjunction" });

// Logout removes only the credential the CLI uses, and environment variables can't be
// removed at all, so name whatever still logs the CLI in.
const describeRemainingLogins = async (envLogin: boolean): Promise<string | undefined> => {
  const remaining: string[] = [];
  const steps: string[] = [];
  if (envLogin) {
    remaining.push("the STORYBLOK_LOGIN/STORYBLOK_TOKEN environment variables");
    steps.push("unset those variables");
  }
  const hasPat = Boolean(await getCredentials());
  if (hasPat) {
    remaining.push("a personal access token");
  }
  const oauthRegions = await getOAuthSessionRegions();
  if (oauthRegions.length > 0) {
    const sessions = oauthRegions.length === 1 ? "an OAuth session" : "OAuth sessions";
    remaining.push(`${sessions} (${oauthRegions.join(", ")})`);
  }
  if (hasPat || oauthRegions.length > 0) {
    steps.push("run `storyblok logout` again");
  }
  if (remaining.length === 0) {
    return undefined;
  }
  const remedy = listFormat.format(steps);
  return `The CLI is still logged in with ${listFormat.format(remaining)}. ${remedy[0].toUpperCase()}${remedy.slice(1)} to log out completely.`;
};

export const logoutCommand = program
  .command(commands.LOGOUT)
  .description("Logout from the Storyblok CLI")
  .action(async () => {
    const ui = getUI();
    ui.title(`${commands.LOGOUT}`, colorPalette.LOGOUT);

    const verbose = program.opts().verbose;
    try {
      const { state, initializeSession, clearOAuthSession } = session();
      await initializeSession();

      if (!state.isLoggedIn) {
        ui.warn(`You are already logged out. If you want to login, please use the login command.`);
        ui.br();
        return;
      }

      if (state.authType === "oauth" && state.region) {
        // Revoke the grant server-side (best-effort) before clearing the local session,
        // so the tokens can no longer mint new tokens after logout. A network/API failure
        // must not block the local logout.
        const { tokens } = await getOAuthEntry(state.region);
        const tokenToRevoke = tokens?.refresh_token ?? tokens?.access_token;
        if (tokenToRevoke) {
          try {
            const client = resolveOAuthClient();
            await revokeToken(state.region, tokenToRevoke, client);
          } catch (error) {
            ui.warn(`Could not revoke the OAuth session server-side: ${(error as Error).message}`);
          }
        }
        await clearOAuthSession(state.region);
      } else {
        await removeAllCredentials();
      }

      const remaining = await describeRemainingLogins(Boolean(state.envLogin));
      if (remaining) {
        ui.warn(remaining);
      } else {
        ui.ok(`Successfully logged out.`, true);
      }
    } catch (error) {
      handleError(error as Error, verbose);
    }
    ui.br();
  });
