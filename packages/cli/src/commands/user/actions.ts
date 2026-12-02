import chalk from "chalk";
import type { ApiCredential } from "../../utils";
import {
  getCredentialContext,
  getResponseStatus,
  handleAPIError,
  maskToken,
  toError,
} from "../../utils";
import { createMapiClient } from "../../api";
import type { RegionCode } from "../../constants";

export type { User } from "../../types";

// A bare string credential is a PAT.
export const getUser = async (credential: string | ApiCredential, region: RegionCode) => {
  const config: ApiCredential =
    typeof credential === "string" ? { personalAccessToken: credential } : credential;
  const isOauth = "oauthToken" in config;
  try {
    const client = createMapiClient({
      ...config,
      region,
    });

    const { data } = await client.users.me({
      throwOnError: true,
    });

    return data?.user;
  } catch (maybeError) {
    const error = toError(maybeError);
    const status = getResponseStatus(maybeError);
    // A session's credential gets the error layer's remedy instead.
    const customMessage =
      status === 401 && !getCredentialContext()
        ? isOauth
          ? `Your OAuth login has expired or was revoked. Run \`storyblok logout\`, then \`storyblok login --oauth --region ${region}\`.`
          : `The token provided ${chalk.bold(maskToken("personalAccessToken" in config ? config.personalAccessToken : ""))} is invalid.
        Please make sure you are using the correct token and try again.`
        : undefined;
    handleAPIError("get_user", error, customMessage);
  }
};
