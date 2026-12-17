import { describe, expect, it } from "vitest";
import { resolveClientConfig } from "./client-config";

describe("resolveClientConfig", () => {
  it("returns undefined without an access token", () => {
    expect(resolveClientConfig({ clientOptions: { accessToken: "" }, accessToken: "" })).toBe(
      undefined,
    );
  });

  it("creates the config from clientOptions, inlining relations and links by default", () => {
    expect(
      resolveClientConfig({ clientOptions: { accessToken: "token", region: "us", timeout: 5000 } }),
    ).toEqual({
      accessToken: "token",
      region: "us",
      timeout: 5000,
      inlineRelations: true,
      inlineLinks: true,
    });
  });

  it("lets clientOptions turn inlining off", () => {
    expect(
      resolveClientConfig({
        clientOptions: { accessToken: "token", inlineRelations: false, inlineLinks: false },
      }),
    ).toMatchObject({ inlineRelations: false, inlineLinks: false });
  });

  it("takes the access token from clientOptions, then the top level, then apiOptions", () => {
    const apiOptions = { accessToken: "api" };
    expect(
      resolveClientConfig({
        clientOptions: { accessToken: "client" },
        accessToken: "top",
        apiOptions,
      }),
    ).toMatchObject({ accessToken: "client" });
    expect(
      resolveClientConfig({ clientOptions: { accessToken: "" }, accessToken: "top", apiOptions }),
    ).toMatchObject({ accessToken: "top" });
    expect(
      resolveClientConfig({ clientOptions: { accessToken: "" }, accessToken: "", apiOptions }),
    ).toMatchObject({ accessToken: "api" });
  });

  it("takes region from apiOptions, unless clientOptions sets it", () => {
    const apiOptions = { region: "us" as const };

    expect(resolveClientConfig({ accessToken: "token", apiOptions })).toMatchObject({
      region: "us",
    });
    expect(
      resolveClientConfig({ clientOptions: { accessToken: "token", region: "eu" }, apiOptions }),
    ).toMatchObject({ region: "eu" });
  });

  it("ignores every other apiOptions key, such as timeout in seconds", () => {
    const config = resolveClientConfig({
      accessToken: "token",
      apiOptions: {
        timeout: 10,
        headers: { "x-proxy": "a" },
        endpoint: "https://proxy.example.com/storyblok/v2",
      },
    });

    expect(config).toEqual({ accessToken: "token", inlineRelations: true, inlineLinks: true });
  });
});
