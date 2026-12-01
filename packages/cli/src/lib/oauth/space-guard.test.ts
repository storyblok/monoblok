import { describe, expect, it } from "vitest";
import { assertSpaceAllowed } from "./space-guard";

// Space IDs carry their region in their top bits.
const CHINA_SPACE_ID = 1_688_849_860_276_281;
const US_SPACE_ID = 1_500_000;

describe("assertSpaceAllowed", () => {
  it("should pass when the space is in the grant", () => {
    expect(() => assertSpaceAllowed(123, [{ id: 123 }], "eu")).not.toThrow();
  });

  it("should throw when the space is outside the grant", () => {
    expect(() => assertSpaceAllowed(999, [{ id: 123 }], "eu")).toThrow(
      /not covered by your OAuth login/,
    );
  });

  it("should name logout before a login in the same region, since login refuses to run over an existing session", () => {
    expect(() => assertSpaceAllowed(999, [{ id: 123 }], "us")).toThrow(
      "Run `storyblok logout`, then `storyblok login --oauth --region us` and select this space at the consent screen.",
    );
  });

  it("should pass when the grant has no space restriction", () => {
    expect(() => assertSpaceAllowed(999, [], "eu")).not.toThrow();
    expect(() => assertSpaceAllowed(999, undefined, "eu")).not.toThrow();
  });

  it("should pass when no space is targeted", () => {
    expect(() => assertSpaceAllowed(undefined, [{ id: 123 }], "eu")).not.toThrow();
  });

  it.each([
    ["a grant restricted to other spaces", [{ id: 123 }]],
    ["a grant for all spaces", []],
  ])("should name the China region for a China space under %s from another region", (_, spaces) => {
    const check = () => assertSpaceAllowed(CHINA_SPACE_ID, spaces, "eu");

    expect(check).toThrow(/China \(cn\)/);
    expect(check).toThrow("storyblok login --token <token> --region cn");
    expect(check).not.toThrow(/consent screen/);
  });

  it("should name the space's region for a space outside China under a China login", () => {
    const check = () => assertSpaceAllowed(US_SPACE_ID, [], "cn");

    expect(check).toThrow(/United States \(us\)/);
    expect(check).toThrow("storyblok login --oauth --region us");
  });
});
