import chalk from "chalk";
import type { ApiCredential } from "../../utils";
import {
  getRequestCredentialContext,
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
    // Only for a token other than the session's, which is the `login --token` validation
    // path. For the session's own credential, the centralized credential rewrite owns 401
    // messaging, and a customMessage here would suppress it.
    const customMessage =
      status === 401 && getRequestCredentialContext(maybeError).kind === "unknown"
        ? `The token provided ${chalk.bold(maskToken("personalAccessToken" in config ? config.personalAccessToken : ""))} is invalid. Please make sure you are using the correct token and try again.`
        : undefined;
    handleAPIError("get_user", error, customMessage);
  }
};
