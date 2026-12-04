import { OAUTH_LOGIN_SCOPES } from "../../lib/oauth/constants";
import type { RegionCode } from "../../constants";
import type { CredentialContext } from "./credential-context";
import { isRecord } from "../object";

// 403 `error` bodies the Management API returns for a credential it refuses. An endpoint that
// accepts any of several scopes names them all: "Insufficient scope: a or b is required".
const INSUFFICIENT_SCOPE = /^Insufficient scope: (\S+(?: or \S+)*) is required$/;
const UNSUPPORTED_TOKEN_TYPE = "This endpoint does not support this token type";
const SPACE_RESTRICTED = "This token is restricted to specific spaces";
const SPACE_NOT_ALLOWED = "This token does not have access to this space";

// Most endpoints answer `{ error: "…" }`; semantic search nests it as `{ error: { message } }`.
const readServerError = (body: unknown): string | undefined => {
  const error = isRecord(body) ? body.error : undefined;
  if (typeof error === "string") {
    return error;
  }
  return isRecord(error) && typeof error.message === "string" ? error.message : undefined;
};

// The API asks for these only on some requests, such as publishing, so the rest of a run still
// succeeds without them.
const SOMETIMES_REQUIRED_SCOPES = new Set(["stories:publish", "releases:publish"]);

/** Whether the body refuses a scope that only some requests of a run need. */
export function isSometimesRequiredScopeRefusal(body: unknown): boolean {
  const missingScopes = readServerError(body)?.match(INSUFFICIENT_SCOPE)?.[1].split(" or ");
  return missingScopes?.every((scope) => SOMETIMES_REQUIRED_SCOPES.has(scope)) ?? false;
}

/**
 * Whether a 403 refuses the credential the endpoint itself, because of its token type or a
 * missing scope, rather than the space.
 */
export function isEndpointRefusedToCredential(body: unknown): boolean {
  const serverError = readServerError(body);
  return serverError === UNSUPPORTED_TOKEN_TYPE || INSUFFICIENT_SCOPE.test(serverError ?? "");
}

const regionFlag = (region?: RegionCode): string => (region ? ` --region ${region}` : "");

// `storyblok login` refuses to run while a login is stored, so a new login needs a logout first.
const relogin = (loginCommand: string): string =>
  `Run \`storyblok logout\`, then \`${loginCommand}\``;

/**
 * The message for a 401 or 403 that refuses the credential, or `undefined` for any other
 * response. The message names the cause and what to do about it.
 */
export function matchCredentialError(
  status: number,
  body: unknown,
  context: CredentialContext | undefined,
): string | undefined {
  if (!context) {
    return undefined;
  }
  if (context.kind === "asset_token") {
    return status === 401
      ? "The asset token passed with `--asset-token` was rejected. Create an asset access token under the space's Settings, Access Tokens, and pass that instead."
      : undefined;
  }

  const serverError = readServerError(body);
  const { kind, region } = context;
  const isOAuth = kind === "oauth";
  const oauthLogin = `storyblok login --oauth${regionFlag(region)}`;
  const tokenLogin = `storyblok login --token <token>${regionFlag(region)}`;
  const patSource = kind === "env_pat" ? " from the `STORYBLOK_TOKEN` environment variable" : "";
  // Completes "Create a new token …" with how the CLI picks the new token up.
  const useNewPat =
    kind === "env_pat"
      ? ", and set it as `STORYBLOK_TOKEN`."
      : `. ${relogin(tokenLogin)} to use it.`;

  // Only this body rejects the credential itself; any other 401 names a cause a new login
  // doesn't fix, such as a space that requires 2FA (ADR-0037).
  if (status === 401 && serverError === "Unauthorized") {
    if (isOAuth) {
      return `Your OAuth login is no longer valid. It may have expired or been revoked. ${relogin(oauthLogin)} to log in again.`;
    }
    // A stored login may be a token login or an email login, whose token expires.
    return kind === "env_pat"
      ? `Your personal access token${patSource} was rejected. It may have been revoked; create a new one${useNewPat}`
      : `Your stored login was rejected. It may have expired or been revoked. ${relogin(`storyblok login${regionFlag(region)}`)} to log in again.`;
  }
  if (status !== 403 || !serverError) {
    return undefined;
  }

  const missingScopes = serverError.match(INSUFFICIENT_SCOPE)?.[1].split(" or ");
  if (missingScopes) {
    const scopeList = missingScopes.map((scope) => `"${scope}"`).join(" or ");
    const anyOf = missingScopes.length > 1;
    if (isOAuth && !missingScopes.some((scope) => OAUTH_LOGIN_SCOPES.includes(scope))) {
      return `The CLI's OAuth login can't grant ${anyOf ? `any of the ${scopeList} permissions` : `the ${scopeList} permission`}. ${relogin(tokenLogin)} with a personal access token that has ${anyOf ? "one of them" : "it"}.`;
    }
    return isOAuth
      ? `Your OAuth login is missing ${anyOf ? `one of the ${scopeList} permissions` : `the ${scopeList} permission`}. ${relogin(oauthLogin)} and grant ${anyOf ? "one of them" : "it"} on the consent page.`
      : `Your personal access token${patSource} is missing ${anyOf ? `one of the ${scopeList} scopes` : `the ${scopeList} scope`}. Create a new token with ${anyOf ? "one of those scopes" : "that scope"} under My account, Personal access tokens${useNewPat}`;
  }

  if (serverError === UNSUPPORTED_TOKEN_TYPE) {
    const passwordLogin = `storyblok login${regionFlag(region)}`;
    if (isOAuth) {
      return `This command is not available with an OAuth login. ${relogin(tokenLogin)} with a personal access token instead.`;
    }
    return `This command is not available with a personal access token. ${
      kind === "env_pat"
        ? `Unset the \`STORYBLOK_LOGIN\`, \`STORYBLOK_TOKEN\`, and \`STORYBLOK_REGION\` environment variables, then run \`${passwordLogin}\``
        : relogin(passwordLogin)
    } and log in with your email and password.`;
  }

  const grantedIds = context.spaces?.map((space) => space.id) ?? [];
  const credential = isOAuth ? "OAuth login" : `personal access token${patSource}`;

  if (serverError === SPACE_RESTRICTED) {
    const target =
      grantedIds.length > 0
        ? `\`--space\` with one of: ${grantedIds.join(", ")}`
        : "`--space <id>`";
    return `Your ${credential} is limited to specific spaces. Pass ${target}.`;
  }

  if (serverError === SPACE_NOT_ALLOWED) {
    const space = context.space === undefined ? "This space" : `Space ${context.space}`;
    const authorized =
      grantedIds.length > 0 ? ` (authorized spaces: ${grantedIds.join(", ")})` : "";
    return isOAuth
      ? `${space} is not covered by your ${credential}${authorized}. ${relogin(oauthLogin)} and select this space on the consent page.`
      : `${space} is not covered by your ${credential}. Create a new token that covers this space under My account, Personal access tokens${useNewPat}`;
  }

  return undefined;
}
