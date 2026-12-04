import { describe, expect, it } from "vitest";

import { removedOptionsWarning } from "./removed-options";

describe("removedOptionsWarning", () => {
  it("should name every removed option that is set", () => {
    const warning = removedOptionsWarning({
      accessToken: "token",
      bridge: true,
      componentsDir: "~/storyblok",
    });

    expect(warning).toContain("`storyblok.accessToken`, `storyblok.bridge` were removed in v12");
    expect(warning).not.toContain("componentsDir");
  });

  it("should return nothing for current options", () => {
    expect(
      removedOptionsWarning({ componentsDir: "~/storyblok", devtools: false }),
    ).toBeUndefined();
  });
});
