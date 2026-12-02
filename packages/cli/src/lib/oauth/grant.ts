import type { RegionCode } from "../../constants";
import { CommandError } from "../../utils";
import { customFetch, FetchError } from "../../utils/fetch";
import { getStoryblokUrl } from "../../utils/api-routes";
import { logInAgain, oauthRequestError } from "./request-error";
import type { OAuthGrantSpace } from "./store";

export interface GrantIntrospection {
  scopes: string[];
  spaces: OAuthGrantSpace[];
}

/**
 * Asks which scopes and spaces an access token's grant covers. The token response leaves out
 * the spaces.
 */
export const introspectGrant = async (
  region: RegionCode,
  accessToken: string,
): Promise<GrantIntrospection> => {
  const action = "report which spaces the login covers";
  let body: { grant?: Partial<GrantIntrospection> };
  try {
    body = await customFetch<typeof body>(`${getStoryblokUrl(region)}/oauth/grant`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
  } catch (error) {
    if (error instanceof FetchError) {
      const { status } = error.response;
      throw oauthRequestError({
        action,
        status,
        cause: error.message,
        refusal: status >= 400 && status < 500 ? `HTTP ${status}` : undefined,
        remedy: logInAgain(region),
      });
    }
    throw error;
  }

  const { grant } = body;
  // An empty list means unrestricted, so a missing one must not be read as empty.
  if (!grant || !Array.isArray(grant.spaces)) {
    throw new CommandError(
      `Storyblok did not say which spaces the login covers, so the CLI did not save it. ${logInAgain(region)}`,
    );
  }
  return { scopes: grant.scopes ?? [], spaces: grant.spaces };
};
