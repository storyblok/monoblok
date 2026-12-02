import open from "open";
import type { RegionCode } from "../../constants";
import { managementApiRegions } from "../../constants";
import { CommandError } from "../../utils";
import { getUI } from "../ui";
import {
  OAUTH_CALLBACK_PORT,
  OAUTH_CALLBACK_TIMEOUT_MS,
  OAUTH_LOGIN_SCOPES,
  OAUTH_REDIRECT_URI,
  resolveOAuthClient,
} from "./constants";
import type { GrantIntrospection } from "./grant";
import { introspectGrant } from "./grant";
import { generatePkce, generateState } from "./pkce";
import { startCallbackServer } from "./server";
import { withOAuthLock, writeOAuthSession } from "./store";
import { exchangeToken } from "./token-endpoint";

/** Runs the Authorization Code + PKCE login in the browser and stores the login. */
export const performOAuthLogin = async (region: RegionCode): Promise<GrantIntrospection> => {
  // The CLI's OAuth app is not registered in China.
  if (region === "cn") {
    throw new CommandError(
      "OAuth login is not available in the China region. Log in with a personal access token instead: `storyblok login --token <token> --region cn`.",
    );
  }

  const ui = getUI();
  const { verifier, challenge } = generatePkce();
  const state = generateState();
  const { callback } = await startCallbackServer(OAUTH_CALLBACK_PORT, state, region);

  const authorizeUrl = `https://${managementApiRegions[region]}/oauth/init?${new URLSearchParams({
    client_id: resolveOAuthClient().client_id,
    redirect_uri: OAUTH_REDIRECT_URI,
    response_type: "code",
    scope: OAUTH_LOGIN_SCOPES.join(" "),
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  })}`;
  ui.info(
    `Opening your browser to authorize the Storyblok CLI.\nIf it does not open, visit:\n${authorizeUrl}\n` +
      `Waiting up to ${OAUTH_CALLBACK_TIMEOUT_MS / 60_000} minutes for the authorization. Press Ctrl+C to cancel.`,
  );
  // The URL is already printed, so a browser that fails to open is not the end of the login.
  await open(authorizeUrl).catch(() => {
    ui.warn("Could not open your browser. Visit the URL above to continue.");
  });

  const { code } = await callback;
  const tokens = await exchangeToken(region, {
    grant_type: "authorization_code",
    code,
    redirect_uri: OAUTH_REDIRECT_URI,
    code_verifier: verifier,
  });
  // Without the space list, the space guard would read the login as unrestricted, so nothing
  // is stored unless introspection succeeds.
  const grant = await introspectGrant(region, tokens.access_token);
  await withOAuthLock(() => writeOAuthSession({ region, tokens, spaces: grant.spaces }));
  return grant;
};
