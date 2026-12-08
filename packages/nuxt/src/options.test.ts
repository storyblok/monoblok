import { describe, expect, it } from "vitest";
import { getDeprecationWarnings, toRuntimeConfig } from "./options";
import type { AllModuleOptions } from "./types";

const defaults: AllModuleOptions = {
  accessToken: "",
  clientOptions: { accessToken: "" },
  enableSudoMode: false,
  bridge: true,
  devtools: false,
  componentsDir: "~/storyblok",
  enableServerClient: false,
};

describe("getDeprecationWarnings", () => {
  it("warns about nothing for the defaults and clientOptions", () => {
    expect(getDeprecationWarnings(defaults)).toEqual([]);
    expect(
      getDeprecationWarnings({ ...defaults, clientOptions: { accessToken: "token" } }),
    ).toEqual([]);
  });

  it("warns about the top-level accessToken", () => {
    expect(getDeprecationWarnings({ ...defaults, accessToken: "token" })).toEqual([
      expect.stringMatching(/`storyblok.accessToken` is deprecated.*clientOptions.accessToken/),
    ]);
  });

  it("warns about usePlugin, explaining usePlugin: false", () => {
    expect(getDeprecationWarnings({ ...defaults, usePlugin: true })).toEqual([
      expect.stringMatching(/^`storyblok.usePlugin` is deprecated.*enableSudoMode` instead\.$/),
    ]);
    expect(getDeprecationWarnings({ ...defaults, usePlugin: false })).toEqual([
      expect.stringContaining("`usePlugin: false` is `enableSudoMode: true`"),
    ]);
  });

  it("warns about apiOptions, naming what moves and what is ignored", () => {
    const warnings = getDeprecationWarnings({
      ...defaults,
      apiOptions: {
        region: "us",
        endpoint: "https://api-us.storyblok.com/v2",
        timeout: 10,
        version: "draft",
        resolveNestedRelations: true,
      },
    });

    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatch(/`storyblok.apiOptions` is deprecated/);
    expect(warnings[0]).toContain("Move `region`, `endpoint` (as `baseUrl`) there.");
    expect(warnings[1]).toBe(
      "These `storyblok.apiOptions` have no effect and are ignored: `timeout` (set `clientOptions.timeout`, now in milliseconds), `version` (pass `version` in the `api` option of `useAsyncStoryblok`), `resolveNestedRelations`.",
    );
  });

  it("lists an endpoint that isn't a URL as ignored", () => {
    const warnings = getDeprecationWarnings({ ...defaults, apiOptions: { endpoint: "nope" } });

    expect(warnings[1]).toContain("ignored: `endpoint`.");
  });
});

describe("toRuntimeConfig", () => {
  it("puts every option in the public config without enableServerClient", () => {
    const options = { ...defaults, clientOptions: { accessToken: "token", region: "us" as const } };

    expect(toRuntimeConfig(options)).toEqual({ public: options });
  });

  it("moves every access token to the server config with enableServerClient", () => {
    const { server, public: publicConfig } = toRuntimeConfig({
      ...defaults,
      enableServerClient: true,
      accessToken: "top",
      clientOptions: { accessToken: "client", region: "us" },
      apiOptions: { accessToken: "api", region: "us" },
    });

    expect(server).toEqual({
      accessToken: "top",
      clientOptions: { accessToken: "client" },
      apiOptions: { accessToken: "api" },
    });
    expect(publicConfig).toMatchObject({
      accessToken: "",
      clientOptions: { accessToken: "", region: "us" },
      apiOptions: { region: "us" },
    });
    expect(JSON.stringify(publicConfig)).not.toMatch(/top|client"|api"/);
  });
});
