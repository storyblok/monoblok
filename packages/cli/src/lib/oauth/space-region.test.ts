import { describe, expect, it } from "vitest";
import type { RegionCode } from "../../constants";
import { grantCovers } from "./space-region";

describe("grantCovers", () => {
  it.each<[RegionCode, RegionCode, boolean]>([
    ["eu", "eu", true],
    ["eu", "us", true],
    ["us", "ap", true],
    ["ca", "eu", true],
    ["eu", "cn", false],
    ["cn", "us", false],
    ["cn", "cn", true],
  ])("should report whether a login in %s covers %s: %s", (loginRegion, region, covered) => {
    expect(grantCovers(loginRegion, region)).toBe(covered);
  });
});
