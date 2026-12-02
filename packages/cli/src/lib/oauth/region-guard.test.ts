import { describe, expect, it } from "vitest";
import { assertOAuthRegionCovered } from "./region-guard";

describe("assertOAuthRegionCovered", () => {
  it("should allow a command that requests no region", () => {
    expect(() => assertOAuthRegionCovered(undefined, "eu")).not.toThrow();
  });

  it("should allow the login's own region", () => {
    expect(() => assertOAuthRegionCovered("eu", "eu")).not.toThrow();
  });

  it("should allow a region the same grant covers", () => {
    expect(() => assertOAuthRegionCovered("us", "eu")).not.toThrow();
  });

  it("should reject China for a login in another region, naming both regions", () => {
    expect(() => assertOAuthRegionCovered("cn", "eu")).toThrow(
      /Your OAuth login is for region Europe \(eu\), but region China \(cn\) was requested/,
    );
  });

  it("should point to a token login for China", () => {
    expect(() => assertOAuthRegionCovered("cn", "eu")).toThrow(
      /`storyblok logout`, then `storyblok login --token <token> --region cn`/,
    );
  });

  it("should offer to drop --region instead", () => {
    expect(() => assertOAuthRegionCovered("cn", "eu")).toThrow(
      "or drop `--region` to use Europe (eu).",
    );
  });

  it("should reject another region for a China login", () => {
    expect(() => assertOAuthRegionCovered("us", "cn")).toThrow(
      /storyblok login --oauth --region us/,
    );
  });
});
