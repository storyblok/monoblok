import { getRegion } from "@storyblok/region-helper";
import type { RegionCode } from "../../constants";
import { regionNames } from "../../constants";
import { CommandError } from "../../utils";
import { REGIONS_SHARING_GRANTS } from "./space-region";

const describeRegion = (region: RegionCode): string => `${regionNames[region]} (${region})`;

// China's authorization server does not know the CLI's OAuth app, so only a token logs in there.
const loginCommandFor = (region: RegionCode): string =>
  region === "cn"
    ? "storyblok login --token <token> --region cn"
    : `storyblok login --oauth --region ${region}`;

// A space ID only reveals China when it carries region bits, and EU shares the plain ID range
// with China, so only a region the ID names unambiguously is compared.
const regionOutsideLogin = (
  space: string | number,
  loginRegion: RegionCode,
): RegionCode | undefined => {
  const spaceRegion = getRegion(space);
  if (!spaceRegion || spaceRegion === loginRegion) {
    return undefined;
  }
  const loginSharesGrants = REGIONS_SHARING_GRANTS.has(loginRegion);
  if (loginSharesGrants && spaceRegion === "cn") {
    return spaceRegion;
  }
  if (!loginSharesGrants && spaceRegion !== "eu") {
    return spaceRegion;
  }
  return undefined;
};

/**
 * Stops a command whose space the OAuth login cannot reach: a space in a region with its own
 * authorization server, or one outside the grant's space list. A grant with an empty or absent
 * space list is not space-restricted.
 */
export const assertSpaceAllowed = (
  space: string | number | undefined,
  grantedSpaces: { id: number }[] | undefined,
  loginRegion: RegionCode,
): void => {
  if (space === undefined || space === null || space === "") {
    return;
  }
  const spaceRegion = regionOutsideLogin(space, loginRegion);
  if (spaceRegion) {
    throw new CommandError(
      `Space ${space} is in ${describeRegion(spaceRegion)}, which your OAuth login for ${describeRegion(loginRegion)} does not cover.\n` +
        `Run \`storyblok logout\`, then \`${loginCommandFor(spaceRegion)}\`.`,
    );
  }
  if (!grantedSpaces || grantedSpaces.length === 0) {
    return;
  }
  const target = Number(space);
  if (!grantedSpaces.some((granted) => granted.id === target)) {
    const allowed = grantedSpaces.map((granted) => granted.id).join(", ");
    throw new CommandError(
      `Space ${space} is not covered by your OAuth login (authorized spaces: ${allowed}).\n` +
        `Run \`storyblok logout\`, then \`storyblok login --oauth --region ${loginRegion}\` and select this space at the consent screen.`,
    );
  }
};
