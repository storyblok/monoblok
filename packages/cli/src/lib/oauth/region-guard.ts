import type { RegionCode } from "../../constants";
import { regionNames } from "../../constants";
import { CommandError, formatReloginSteps, loginCommandFor } from "../../utils";
import { grantCovers } from "./space-region";

// `login`, `logout` and `signup` pick their own region. `create --region` sets the new
// project's region, and `create` checks it against the login itself.
const REGION_GUARD_EXEMPT_COMMANDS = new Set(["login", "logout", "signup", "create"]);

export const isRegionGuardExempt = (commandName: string): boolean =>
  REGION_GUARD_EXEMPT_COMMANDS.has(commandName);

const describe = (region: RegionCode): string => `${regionNames[region]} (${region})`;

/**
 * Stops a command whose `--region` the OAuth login's grant does not cover. The session
 * ignores `--region`, so without this the command would silently use the login's region.
 */
export const assertOAuthRegionCovered = (
  requested: RegionCode | undefined,
  loginRegion: RegionCode | undefined,
): void => {
  if (!requested || !loginRegion || grantCovers(loginRegion, requested)) {
    return;
  }
  throw new CommandError(
    `Your OAuth login is for region ${describe(loginRegion)}, but region ${describe(requested)} was requested. ` +
      `${formatReloginSteps(loginCommandFor(requested))} to use that region, or drop \`--region\` to use ${describe(loginRegion)}.`,
  );
};
