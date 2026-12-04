import type { TokenProviderContext } from "@storyblok/management-api-client";
import { type RegionCode, regionsDomain } from "./constants";
import { addCredentials, getCredentials } from "./creds";
import type { OAuthGrantSpace } from "./lib/oauth/store";
import { hasOAuthSession, readOAuthSession } from "./lib/oauth/store";
import { createOAuthTokenProvider } from "./lib/oauth/token-provider";
import { getUI } from "./lib/ui";

export interface SessionState {
  isLoggedIn: boolean;
  login?: string;
  password?: string;
  region?: RegionCode;
  envLogin?: boolean;
  authType?: "pat" | "oauth";
  oauthSpaces?: OAuthGrantSpace[];
  // Resolves the OAuth access token per request, renewing it as needed.
  oauthTokenProvider?: (context: TokenProviderContext) => Promise<string>;
}

let sessionInstance: ReturnType<typeof createSession> | null = null;

/**
 * A personal access token always takes precedence over an OAuth login. Say so, otherwise a
 * fresh `storyblok login --oauth` silently has no effect.
 */
export async function warnIfOAuthLoginShadowed(state: SessionState): Promise<void> {
  if (state.authType !== "pat" || !(await hasOAuthSession())) {
    return;
  }
  const [patSource, remedy] = state.envLogin
    ? [
        "the personal access token from the `STORYBLOK_LOGIN`, `STORYBLOK_TOKEN` and `STORYBLOK_REGION` environment variables",
        "Unset those variables",
      ]
    : ["the stored personal access token", "Run `storyblok logout`"];
  getUI().warn(
    `You have an OAuth login, but the CLI uses ${patSource}, which takes precedence. ${remedy} to use the OAuth login.`,
  );
}

function createSession() {
  const state: SessionState = {
    isLoggedIn: false,
  };

  async function initializeSession() {
    state.oauthSpaces = undefined;
    state.oauthTokenProvider = undefined;

    // First, check for environment variables
    const envCredentials = getEnvCredentials();
    if (envCredentials) {
      state.isLoggedIn = true;
      state.login = envCredentials.login;
      state.password = envCredentials.password;
      state.region = envCredentials.region as RegionCode;
      state.envLogin = true;
      state.authType = "pat";
      return;
    }

    // If no environment variables, fall back to .storyblok/credentials.json
    const credentials = await getCredentials();
    const patEntry = credentials ? Object.values(credentials)[0] : undefined;
    if (patEntry) {
      state.isLoggedIn = true;
      state.login = patEntry.login;
      state.password = patEntry.password;
      state.region = patEntry.region as RegionCode;
      state.authType = "pat";
    } else {
      const oauthSession = await readOAuthSession();
      state.isLoggedIn = Boolean(oauthSession);
      state.login = undefined;
      state.password = undefined;
      state.region = oauthSession?.region;
      state.authType = oauthSession ? "oauth" : undefined;
      if (oauthSession) {
        state.oauthSpaces = oauthSession.spaces;
        state.oauthTokenProvider = createOAuthTokenProvider(oauthSession);
      }
    }
    state.envLogin = false;
  }

  function getEnvCredentials() {
    const envLogin = process.env.STORYBLOK_LOGIN || process.env.TRAVIS_STORYBLOK_LOGIN;
    const envPassword = process.env.STORYBLOK_TOKEN || process.env.TRAVIS_STORYBLOK_TOKEN;
    const envRegion = process.env.STORYBLOK_REGION || process.env.TRAVIS_STORYBLOK_REGION;

    if (envLogin && envPassword && envRegion) {
      return {
        login: envLogin,
        password: envPassword,
        region: envRegion,
      };
    }
    return null;
  }

  async function persistCredentials(region: RegionCode) {
    if (state.isLoggedIn && state.login && state.password && state.region) {
      await addCredentials({
        machineName: regionsDomain[region] || "mapi.storyblok.com",
        login: state.login,
        password: state.password,
        region: state.region,
      });
    } else {
      throw new Error("No credentials to save.");
    }
  }

  function updateSession(login: string, password: string, region: RegionCode) {
    state.isLoggedIn = true;
    state.login = login;
    state.password = password;
    state.region = region;
  }

  function logout() {
    state.isLoggedIn = false;
    state.login = undefined;
    state.password = undefined;
    state.region = undefined;
    state.authType = undefined;
  }

  return {
    state,
    initializeSession,
    updateSession,
    persistCredentials,
    logout,
  };
}

export function session() {
  if (!sessionInstance) {
    sessionInstance = createSession();
  }
  return sessionInstance;
}
