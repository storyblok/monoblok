import type { TokenProviderContext } from "@storyblok/management-api-client";
import type { RegionCode } from "../../constants";
import { CommandError } from "../../utils";
import { getLogger } from "../logger/logger";
import type { OAuthSession, OAuthTokens } from "./store";
import { readOAuthSession, withOAuthLock, writeOAuthSession } from "./store";
import { exchangeToken, TokenRequestRefusedError } from "./token-endpoint";

const RENEW_WITHIN_MS = 60_000;

const expiresWithin = (tokens: OAuthTokens, ms: number): boolean =>
  !(Date.parse(tokens.expires_at) - Date.now() > ms);

const logInAgainSteps = (region: RegionCode): string =>
  `Run \`storyblok logout\`, then \`storyblok login --oauth --region ${region}\``;

/** The OAuth login can no longer be used. Only a new login recovers from it. */
export class OAuthLoginEndedError extends CommandError {
  constructor(message: string) {
    super(message);
    this.name = "OAuthLoginEndedError";
  }
}

const loginRevoked = (region: RegionCode): OAuthLoginEndedError =>
  new OAuthLoginEndedError(
    `Your OAuth login was revoked or is no longer valid. ${logInAgainSteps(region)}.`,
  );

const loginWithoutStayConnectedEnded = (region: RegionCode): OAuthLoginEndedError =>
  new OAuthLoginEndedError(
    `Your OAuth login has ended, because it was authorized without "Stay connected". ${logInAgainSteps(region)}, and keep "Stay connected" selected.`,
  );

/**
 * Builds the `oauthToken` function the management API client calls before every request. It
 * renews the token shortly before it expires, or once the API rejects it, under the
 * `oauth.json` lock (ADR-0037). An ended login fails every later request of this provider
 * without asking Storyblok again.
 */
export const createOAuthTokenProvider = ({
  region,
  tokens: storedTokens,
}: OAuthSession): ((context: TokenProviderContext) => Promise<string>) => {
  let tokens = storedTokens;
  let endedError: OAuthLoginEndedError | undefined;
  const pendingRenewals = new Map<string | undefined, Promise<OAuthTokens>>();

  const renewUnderLock = (rejectedToken: string | undefined): Promise<OAuthTokens> =>
    withOAuthLock(async () => {
      const session = await readOAuthSession();
      if (!session) {
        throw loginRevoked(region);
      }
      // Another process may have renewed the tokens already.
      const stored = session.tokens;
      if (stored.access_token !== rejectedToken && !expiresWithin(stored, RENEW_WITHIN_MS)) {
        return stored;
      }
      if (!stored.refresh_token) {
        throw rejectedToken ? loginRevoked(region) : loginWithoutStayConnectedEnded(region);
      }

      let renewed: OAuthTokens;
      try {
        renewed = await exchangeToken(region, {
          grant_type: "refresh_token",
          refresh_token: stored.refresh_token,
        });
      } catch (error) {
        if (error instanceof TokenRequestRefusedError) {
          throw new OAuthLoginEndedError(
            `Your OAuth login has ended (${error.reason}). ${logInAgainSteps(region)}.`,
          );
        }
        throw error;
      }
      const renewedTokens = {
        ...renewed,
        refresh_token: renewed.refresh_token ?? stored.refresh_token,
      };
      await writeOAuthSession({ ...session, tokens: renewedTokens });
      return renewedTokens;
    });

  // Concurrent requests share one renewal. A renewal for a rejected token does not join a
  // plain one, which may return that same token.
  const renew = async (rejectedToken?: string): Promise<string> => {
    let pending = pendingRenewals.get(rejectedToken);
    if (!pending) {
      pending = renewUnderLock(rejectedToken).finally(() => {
        pendingRenewals.delete(rejectedToken);
      });
      pendingRenewals.set(rejectedToken, pending);
    }
    try {
      tokens = await pending;
      return tokens.access_token;
    } catch (error) {
      if (error instanceof OAuthLoginEndedError) {
        endedError = error;
      }
      throw error;
    }
  };

  return async ({ rejectedToken }) => {
    if (endedError) {
      throw endedError;
    }
    if (rejectedToken) {
      return renew(rejectedToken);
    }
    if (!expiresWithin(tokens, RENEW_WITHIN_MS)) {
      return tokens.access_token;
    }
    if (!tokens.refresh_token) {
      if (!expiresWithin(tokens, 0)) {
        return tokens.access_token;
      }
      endedError = loginWithoutStayConnectedEnded(region);
      throw endedError;
    }
    try {
      return await renew();
    } catch (error) {
      // A temporary failure must not fail requests the current token can still serve.
      if (error instanceof OAuthLoginEndedError || expiresWithin(tokens, 0)) {
        throw error;
      }
      getLogger().warn("Could not renew the OAuth login", { message: (error as Error).message });
      return tokens.access_token;
    }
  };
};
