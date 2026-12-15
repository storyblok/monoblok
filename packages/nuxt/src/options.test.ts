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
    expect(
      getDeprecationWarnings({
        ...defaults,
        apiOptions: { region: "us", endpoint: "https://proxy.example.com/v2", timeout: 10 },
      }),
    ).toEqual([
      "`storyblok.apiOptions` is deprecated and will be removed in the next major version. Use `storyblok.clientOptions`, which takes the `@storyblok/api-client` options. Only `accessToken` and `region` still take effect. Ignored: `endpoint`, `timeout`.",
    ]);
  });

  it("lists no ignored apiOptions when all of them still take effect", () => {
    const [warning] = getDeprecationWarnings({ ...defaults, apiOptions: { region: "us" } });

    expect(warning).toContain("`storyblok.apiOptions` is deprecated");
    expect(warning).not.toContain("Ignored");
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
      apiOptions: { accessToken: "api", region: "us", oauthToken: "oauth" },
    });

    expect(server).toEqual({
      accessToken: "top",
      clientOptions: { accessToken: "client" },
      apiOptions: { accessToken: "api" },
    });
    expect(publicConfig).toMatchObject({
      accessToken: "",
      clientOptions: { accessToken: "", region: "us" },
    });
    expect(publicConfig.apiOptions).toEqual({ region: "us" });
    expect(JSON.stringify(publicConfig)).not.toMatch(/top|client"|api"|oauth/);
  });
});
