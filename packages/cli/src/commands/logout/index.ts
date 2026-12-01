import { getCredentials, removeAllCredentials } from "../../creds";
import type { RegionCode } from "../../constants";
import { colorPalette, commands, regionCodes, regionNames, regions } from "../../constants";
import { getProgram } from "../../program";
import { CommandError, handleError } from "../../utils";
import { session } from "../../session";
import { getUI } from "../../lib/ui";
import { resolveOAuthClient } from "../../lib/oauth/client";
import { clearOAuthTokens, getOAuthEntry, getOAuthSessionRegions } from "../../lib/oauth/store";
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

// Revokes the grant server-side (best-effort) before clearing the local session, so the
// tokens can no longer mint new tokens after logout. A network/API failure must not block
// the local logout.
const revokeOAuthSession = async (region: RegionCode): Promise<void> => {
  const { tokens } = await getOAuthEntry(region);
  const tokenToRevoke = tokens?.refresh_token ?? tokens?.access_token;
  if (!tokenToRevoke) {
    return;
  }
  try {
    await revokeToken(region, tokenToRevoke, resolveOAuthClient());
  } catch (error) {
    getUI().warn(`Could not revoke the OAuth session server-side: ${(error as Error).message}`);
  }
};

const parseRegion = (region: string | undefined): RegionCode | undefined => {
  if (region === undefined) {
    return undefined;
  }
  const code = regionCodes.find((candidate) => candidate === region);
  if (code) {
    return code;
  }
  throw new CommandError(
    `The provided region: ${region} is not valid. Please use one of the following values: ${Object.values(regions).join(" | ")}`,
  );
};

const describeRegion = (region: RegionCode): string => `${regionNames[region]} (${region})`;

export const logoutCommand = program
  .command(commands.LOGOUT)
  .description("Logout from the Storyblok CLI")
  .option(
    "-r, --region <region>",
    `Log out of the login in this region only, keeping OAuth sessions in other regions. You can use the values: ${Object.values(regions).join(",")}.`,
  )
  .action(async (options: { region?: string }) => {
    const ui = getUI();
    ui.title(`${commands.LOGOUT}`, colorPalette.LOGOUT);

    const verbose = program.opts().verbose;
    try {
      const region = parseRegion(options.region);

      const { state, initializeSession, clearOAuthSession } = session();
      await initializeSession();

      if (region) {
        if ((await getOAuthSessionRegions()).includes(region)) {
          await revokeOAuthSession(region);
          if (state.authType === "oauth" && state.region === region) {
            await clearOAuthSession(region);
          } else {
            await clearOAuthTokens(region);
          }
        } else if (state.authType === "pat" && !state.envLogin && state.region === region) {
          await removeAllCredentials();
        } else {
          throw new CommandError(
            `You have no login in region ${describeRegion(region)}, so nothing was logged out.`,
          );
        }
      } else if (!state.isLoggedIn) {
        ui.warn(`You are already logged out. If you want to login, please use the login command.`);
        ui.br();
        return;
      } else if (state.authType === "oauth" && state.region) {
        await revokeOAuthSession(state.region);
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
