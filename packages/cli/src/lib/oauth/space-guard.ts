import { getRegion } from "@storyblok/region-helper";
import type { RegionCode } from "../../constants";
import { regionNames } from "../../constants";
import { CommandError } from "../../utils";
import { grantCovers } from "./space-region";

const describeRegion = (region: RegionCode): string => `${regionNames[region]} (${region})`;

// OAuth login is not available in China (ADR-0036).
export const loginCommandFor = (region: RegionCode): string =>
  region === "cn"
    ? "storyblok login --token <token> --region cn"
    : `storyblok login --oauth --region ${region}`;

// EU shares the plain space ID range with China, so an ID that reads as EU may be a China space.
const regionOutsideLogin = (
  space: string | number,
  loginRegion: RegionCode,
): RegionCode | undefined => {
  const spaceRegion = getRegion(space);
  const mayBeLoginRegion = spaceRegion === "eu" && loginRegion === "cn";
  return spaceRegion && !mayBeLoginRegion && !grantCovers(loginRegion, spaceRegion)
    ? spaceRegion
    : undefined;
};

/**
 * Stops a command whose space the OAuth login cannot reach: a space in a region the login does
 * not cover, or one outside the grant's space list. A grant with an empty or absent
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
        `Run \`storyblok logout\`, then \`storyblok login --oauth --region ${loginRegion}\` and select this space on the consent page.`,
    );
  }
};
