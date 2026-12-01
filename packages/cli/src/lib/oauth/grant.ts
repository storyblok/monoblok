import type { RegionCode } from "../../constants";
import { CommandError } from "../../utils";
import { customFetch, FetchError } from "../../utils/fetch";
import { getStoryblokUrl } from "../../utils/api-routes";
import { logInAgain, oauthRequestError } from "./request-error";
import type { OAuthGrantSpace } from "./store";

const GRANT_ACTION = "report which spaces the login covers";

export interface GrantIntrospection {
  scopes: string[];
  expires_at?: string;
  app: { client_id: string; name: string };
  spaces: OAuthGrantSpace[];
}

// GET /v1/oauth/grant returns the scopes, expiry, client and granted spaces for the
// access token; the token response itself omits space ids. The payload is nested under a
// `grant` root key, so unwrap it before reading the fields.
export const introspectGrant = async (
  region: RegionCode,
  accessToken: string,
): Promise<GrantIntrospection> => {
  let body: { grant?: GrantIntrospection };
  try {
    body = await customFetch<{ grant?: GrantIntrospection }>(
      `${getStoryblokUrl(region)}/oauth/grant`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      },
    );
  } catch (error) {
    if (error instanceof FetchError) {
      throw oauthRequestError({
        action: GRANT_ACTION,
        status: error.response.status,
        cause: error.message,
        remedy: logInAgain(region),
      });
    }
    throw error;
  }

  const data = body.grant;
  // An empty `spaces` list means unrestricted, so a missing one must not be read as empty.
  if (!data || !Array.isArray(data.spaces)) {
    throw new CommandError(
      `Storyblok did not say which spaces the login covers, so the CLI did not save it. ${logInAgain(region)}`,
    );
  }
  return {
    scopes: data.scopes ?? [],
    expires_at: data.expires_at,
    app: data.app ?? { client_id: "", name: "" },
    spaces: data.spaces,
  };
};
