import { vol } from "memfs";
import { oauthPath } from "../src/credentials-file";
import type { OAuthSession, OAuthTokens } from "../src/lib/oauth/store";

export const inSeconds = (seconds: number): string =>
  new Date(Date.now() + seconds * 1000).toISOString();

/**
 * Stores an OAuth login in the mocked file system, as `storyblok login --oauth` does. Pass
 * `refresh_token: undefined` for a login without "Stay connected".
 */
export const seedOAuthSession = ({
  tokens,
  ...session
}: Partial<Omit<OAuthSession, "tokens">> & { tokens?: Partial<OAuthTokens> } = {}): void => {
  vol.fromJSON({
    [oauthPath()]: JSON.stringify({
      version: 1,
      region: "eu",
      spaces: [],
      ...session,
      tokens: {
        access_token: "sb_oat_current",
        refresh_token: "sb_ort_current",
        expires_at: inSeconds(600),
        ...tokens,
      },
    }),
  });
};
