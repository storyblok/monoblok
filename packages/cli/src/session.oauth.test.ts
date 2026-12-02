import { beforeEach, describe, expect, it, vi } from "vitest";
import { vol } from "memfs";
import { seedOAuthSession } from "../test/oauth";
import { credentialsPath, oauthPath } from "./credentials-file";

vi.mock("node:fs");
vi.mock("node:fs/promises");
vi.unmock("./session");

const storePat = (): void => {
  vol.fromJSON({
    [credentialsPath()]: JSON.stringify({
      "api.storyblok.com": { login: "me@example.com", password: "pat-token", region: "eu" },
    }),
  });
};

const initializedSession = async () => {
  const { session } = await import("./session");
  await session().initializeSession();
  return session().state;
};

describe("session OAuth support", () => {
  beforeEach(() => {
    vol.reset();
    vi.resetModules();
    delete process.env.STORYBLOK_LOGIN;
    delete process.env.STORYBLOK_TOKEN;
    delete process.env.STORYBLOK_REGION;
  });

  it("should load the stored OAuth login when no PAT exists", async () => {
    seedOAuthSession({ region: "us", spaces: [{ id: 5, region: "us" }] });

    const state = await initializedSession();

    expect(state).toMatchObject({
      isLoggedIn: true,
      authType: "oauth",
      region: "us",
      oauthSpaces: [{ id: 5, region: "us" }],
    });
    await expect(state.oauthTokenProvider?.({})).resolves.toBe("sb_oat_current");
  });

  it("should prefer a stored PAT over an OAuth login", async () => {
    seedOAuthSession();
    storePat();

    const state = await initializedSession();

    expect(state.authType).toBe("pat");
    expect(state.password).toBe("pat-token");
    expect(state.oauthTokenProvider).toBeUndefined();
  });

  it("should ignore an entry in credentials.json that carries no login or token", async () => {
    // Written by a CLI that kept OAuth state in credentials.json.
    vol.fromJSON({
      [credentialsPath()]: JSON.stringify({ oauth: { eu: { tokens: { access_token: "stale" } } } }),
    });

    expect((await initializedSession()).isLoggedIn).toBe(false);

    seedOAuthSession();
    expect((await initializedSession()).authType).toBe("oauth");
  });

  it("should fail with the file and a remedy when oauth.json cannot be read", async () => {
    vol.fromJSON({ [`${oauthPath()}/entry`]: "" });

    await expect(initializedSession()).rejects.toThrow(`Cannot read ${oauthPath()}.`);
  });
});
