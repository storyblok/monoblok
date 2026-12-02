import { getRegion } from "@storyblok/region-helper";
import type { RegionCode } from "../../constants";
import type { CredentialContext } from "./credential-context";

export type CredentialHint = {
  errorId: "insufficient_scope" | "forbidden" | "unauthorized";
  message: string;
  /** Bulk runs stop on it (ADR-0037). */
  fatal: true;
};

// 403 `error` bodies the Management API returns for a credential it refuses. An endpoint that
// accepts any of several scopes names them all: "Insufficient scope: a or b is required".
const INSUFFICIENT_SCOPE = /^Insufficient scope: (\S+(?: or \S+)*) is required$/;
const UNSUPPORTED_TOKEN_TYPE = "This endpoint does not support this token type";
const SPACE_RESTRICTED = "This token is restricted to specific spaces";
const SPACE_NOT_ALLOWED = "This token does not have access to this space";

/**
 * `storyblok login` refuses to run while a session is on disk, so a remedy that ends in a
 * fresh login has to name the logout that makes it possible.
 */
export function formatReloginSteps(loginCommand: string): string {
  return `Run \`storyblok logout\`, then \`${loginCommand}\``;
}

/** OAuth login doesn't cover China (ADR-0036). */
export function loginCommandFor(region?: RegionCode): string {
  if (region === "cn") {
    return "storyblok login --token <token> --region cn";
  }
  return region ? `storyblok login --oauth --region ${region}` : "storyblok login --oauth";
}

const regionFlag = (region?: RegionCode): string => (region ? ` --region ${region}` : "");

const tokenLoginCommand = (region?: RegionCode): string =>
  `storyblok login --token <token>${regionFlag(region)}`;

/** Shared by the API's 401 and a refresh the token endpoint rejects: both mean a dead login. */
export function formatOAuthLoginExpiredMessage(region?: RegionCode): string {
  return `Your OAuth login is no longer valid. It may have expired or been revoked. ${formatReloginSteps(loginCommandFor(region))} to log in again.`;
}

function formatAuthorizedSpacesParenthetical(grantedSpaceIds: number[]): string {
  return grantedSpaceIds.length > 0 ? ` (authorized spaces: ${grantedSpaceIds.join(", ")})` : "";
}

/**
 * Shared by the `oauth/space-guard.ts` pre-flight check and the post-flight 403 branch,
 * so a user sees identical wording whichever one catches the problem first. OAuth only:
 * the API restricts spaces for any scoped credential, but the pre-flight guard this
 * mirrors only ever runs for an OAuth grant (see `program.ts`).
 */
export function formatSpaceNotAllowedMessage(
  space: string | number,
  grantedSpaceIds: number[],
  region?: RegionCode,
): string {
  return (
    `Space ${space} is not covered by your OAuth login${formatAuthorizedSpacesParenthetical(grantedSpaceIds)}. ` +
    `${formatReloginSteps(loginCommandFor(region))} and select this space on the consent page.`
  );
}

const ENV_TOKEN_SOURCE = " from the `STORYBLOK_TOKEN` environment variable";

/** Where the personal access token came from, so a remedy can say where to replace it. */
function patSource(context: CredentialContext): string {
  return context.fromEnvironment ? ENV_TOKEN_SOURCE : "";
}

/** Completes "Create a new token …" with how the CLI picks the new token up. */
function formatUseNewPatStep(context: CredentialContext): string {
  return context.fromEnvironment
    ? ", and set it as `STORYBLOK_TOKEN`."
    : `. ${formatReloginSteps(tokenLoginCommand(context.region))} to use it.`;
}

function formatPatSpaceNotAllowedMessage(
  space: string | number,
  grantedSpaceIds: number[],
  context: CredentialContext,
): string {
  return (
    `Space ${space} is not covered by your personal access token${patSource(context)}${formatAuthorizedSpacesParenthetical(grantedSpaceIds)}. ` +
    `Create a new token that covers this space under My account, Personal access tokens${formatUseNewPatStep(context)}`
  );
}

/**
 * Identifies a credential that cannot reach an endpoint at all, because of its token type
 * or a missing scope. Distinct from a space restriction, which must still fail loudly
 * rather than degrade gracefully. See `assets/scope.ts#listLibrariesOrDegrade`.
 */
export function isEndpointRefusedToCredential(serverError: string | undefined): boolean {
  return serverError === UNSUPPORTED_TOKEN_TYPE || INSUFFICIENT_SCOPE.test(serverError ?? "");
}

function credentialLabel(kind: CredentialContext["kind"]): string {
  return kind === "oauth" ? "Your OAuth login" : "Your personal access token";
}

export function matchCredentialError(
  status: number,
  serverError: string | undefined,
  context: CredentialContext,
): CredentialHint | undefined {
  if (context.kind === "unknown") {
    return undefined;
  }
  if (context.kind === "asset_token") {
    return status === 401
      ? {
          errorId: "unauthorized",
          fatal: true,
          message:
            "The asset token passed with `--asset-token` was rejected. Create an asset access token under the space's Settings, Access Tokens, and pass that instead.",
        }
      : undefined;
  }
  const isOAuth = context.kind === "oauth";

  // Any other 401 names a cause a new login doesn't fix, such as a space that requires 2FA.
  if (status === 401 && serverError && serverError !== "Unauthorized") {
    return { errorId: "unauthorized", fatal: true, message: serverError };
  }

  if (status === 401) {
    return {
      errorId: "unauthorized",
      fatal: true,
      message: isOAuth
        ? formatOAuthLoginExpiredMessage(context.region)
        : context.fromEnvironment
          ? `Your personal access token${ENV_TOKEN_SOURCE} was rejected. It may have been revoked; create a new one and set it as \`STORYBLOK_TOKEN\`.`
          : `Your personal access token was rejected. It may have been revoked; create a new one. ${formatReloginSteps(tokenLoginCommand(context.region))} to use it.`,
    };
  }

  if (status !== 403 || !serverError) {
    return undefined;
  }

  const missingScopes = serverError.match(INSUFFICIENT_SCOPE)?.[1].split(" or ");
  if (missingScopes) {
    const scopeList = missingScopes.map((scope) => `"${scope}"`).join(" or ");
    const anyOf = missingScopes.length > 1;
    return {
      errorId: "insufficient_scope",
      fatal: true,
      message: isOAuth
        ? `Your OAuth login is missing ${anyOf ? `one of the ${scopeList} permissions` : `the ${scopeList} permission`}. ${formatReloginSteps(loginCommandFor(context.region))} and grant ${anyOf ? "one of them" : "it"} on the consent page.`
        : `Your personal access token${patSource(context)} is missing ${anyOf ? `one of the ${scopeList} scopes` : `the ${scopeList} scope`}. Create a new token with ${anyOf ? "one of those scopes" : "that scope"} under My account, Personal access tokens${formatUseNewPatStep(context)}`,
    };
  }

  if (serverError === UNSUPPORTED_TOKEN_TYPE) {
    return {
      errorId: "forbidden",
      fatal: true,
      message: isOAuth
        ? `This command is not available with an OAuth login yet. ${formatReloginSteps(tokenLoginCommand(context.region))} with a personal access token instead.`
        : `This command is not available with a personal access token. ${
            context.fromEnvironment
              ? `Unset the \`STORYBLOK_LOGIN\`, \`STORYBLOK_TOKEN\`, and \`STORYBLOK_REGION\` environment variables, then run \`storyblok login${regionFlag(context.region)}\``
              : formatReloginSteps(`storyblok login${regionFlag(context.region)}`)
          } and log in with your email and password.`,
    };
  }

  if (serverError === SPACE_RESTRICTED) {
    const ids = context.spaces?.map((space) => space.id) ?? [];
    const target = ids.length > 0 ? `\`--space\` with one of: ${ids.join(", ")}` : "`--space <id>`";
    return {
      errorId: "forbidden",
      fatal: true,
      message: `${credentialLabel(context.kind)} is limited to specific spaces. Pass ${target}.`,
    };
  }

  if (serverError === SPACE_NOT_ALLOWED) {
    const ids = context.spaces?.map((space) => space.id) ?? [];
    return {
      errorId: "forbidden",
      fatal: true,
      message: isOAuth
        ? formatSpaceNotAllowedMessage(context.space ?? "unknown", ids, context.region)
        : formatPatSpaceNotAllowedMessage(context.space ?? "unknown", ids, context),
    };
  }

  return undefined;
}

// The space itself, or one of its collections: a 404 there means the space wasn't found.
const SPACE_LEVEL_PATH = /^\/v1\/spaces\/(\d+)(?:\/[a-z_]+)?\/?$/;

/**
 * A hint for a space the OAuth login's API can't find. Older space IDs don't say whether
 * the space is in Europe or China, and OAuth login doesn't cover China.
 */
export function formatChinaSpaceHint(
  status: number,
  requestPath: string | undefined,
  context: CredentialContext,
): string | undefined {
  const spaceId = requestPath?.match(SPACE_LEVEL_PATH)?.[1];
  if (status !== 404 || context.kind !== "oauth" || !spaceId) {
    return undefined;
  }
  const couldBeInChina = getRegion(spaceId) === "eu" && getRegion(spaceId, "cn") === "cn";
  return couldBeInChina
    ? `Space ${spaceId} may be in China, which needs a token login. ${formatReloginSteps(loginCommandFor("cn"))}.`
    : undefined;
}
