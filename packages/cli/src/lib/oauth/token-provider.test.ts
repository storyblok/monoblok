import { beforeEach, describe, expect, it, vi } from "vitest";
import { vol } from "memfs";
import type { OAuthTokens } from "./store";

vi.mock("node:fs");
vi.mock("node:fs/promises");

const refreshOAuthTokens = vi.fn();
vi.mock("./refresh", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./refresh")>()),
  refreshOAuthTokens: (...args: unknown[]) => refreshOAuthTokens(...args),
}));

const { createOAuthTokenProvider } = await import("./token-provider");
const { OAuthSessionExpiredError } = await import("./refresh");

const inSeconds = (seconds: number): string => new Date(Date.now() + seconds * 1000).toISOString();

const refreshedTo = (accessToken: string): OAuthTokens => ({
  auth_type: "oauth",
  access_token: accessToken,
  refresh_token: "sb_ort_new",
  expires_at: inSeconds(900),
});

describe("OAuth token provider", () => {
  beforeEach(() => {
    refreshOAuthTokens.mockReset();
    vol.reset();
    vol.fromJSON({
      [`${process.env.HOME}/.storyblok/oauth.json`]: JSON.stringify({
        version: 1,
        activeRegion: "eu",
        regions: { eu: { tokens: refreshedTo("sb_oat_old") } },
      }),
    });
  });

  it("should serve the stored token without refreshing while it is fresh", async () => {
    const state = { oauthAccessToken: "sb_oat_current", oauthExpiresAt: inSeconds(600) };

    await expect(createOAuthTokenProvider("eu", state)()).resolves.toBe("sb_oat_current");
    expect(refreshOAuthTokens).not.toHaveBeenCalled();
  });

  it("should wait for a refresh when the token is about to expire", async () => {
    refreshOAuthTokens.mockResolvedValue(refreshedTo("sb_oat_new"));
    const state = { oauthAccessToken: "sb_oat_old", oauthExpiresAt: inSeconds(30) };

    await expect(createOAuthTokenProvider("eu", state)()).resolves.toBe("sb_oat_new");
    expect(state.oauthAccessToken).toBe("sb_oat_new");
  });

  it("should keep serving the current token while refreshing in the background", async () => {
    let completeRefresh: (tokens: OAuthTokens) => void = () => {};
    refreshOAuthTokens.mockReturnValue(
      new Promise<OAuthTokens>((resolve) => {
        completeRefresh = resolve;
      }),
    );
    const state = { oauthAccessToken: "sb_oat_old", oauthExpiresAt: inSeconds(120) };
    const provideToken = createOAuthTokenProvider("eu", state);

    // The request is served immediately, without waiting for the refresh.
    await expect(provideToken()).resolves.toBe("sb_oat_old");
    await expect(provideToken()).resolves.toBe("sb_oat_old");
    expect(refreshOAuthTokens).toHaveBeenCalledTimes(1);

    completeRefresh(refreshedTo("sb_oat_new"));
    await vi.waitFor(() => expect(state.oauthAccessToken).toBe("sb_oat_new"));
    await expect(provideToken()).resolves.toBe("sb_oat_new");
  });

  it("should not fail a request when the background refresh fails", async () => {
    refreshOAuthTokens.mockRejectedValue(new Error("network down"));
    const state = { oauthAccessToken: "sb_oat_old", oauthExpiresAt: inSeconds(120) };

    await expect(createOAuthTokenProvider("eu", state)()).resolves.toBe("sb_oat_old");
  });

  it("should keep serving the current token when a refresh fails before it expires", async () => {
    refreshOAuthTokens.mockRejectedValue(new Error("Token endpoint error (502)"));
    const state = { oauthAccessToken: "sb_oat_old", oauthExpiresAt: inSeconds(30) };
    const provideToken = createOAuthTokenProvider("eu", state);

    const tokens = await Promise.all(Array.from({ length: 10 }, () => provideToken()));

    expect(tokens).toEqual(Array.from({ length: 10 }, () => "sb_oat_old"));
  });

  it("should fail when a refresh fails after the token expired", async () => {
    refreshOAuthTokens.mockRejectedValue(new Error("Token endpoint error (502)"));
    const state = { oauthAccessToken: "sb_oat_old", oauthExpiresAt: inSeconds(-1) };

    await expect(createOAuthTokenProvider("eu", state)()).rejects.toThrow("Token endpoint error");
  });

  it("should report a failed refresh to the user, once, as well as throwing", async () => {
    refreshOAuthTokens.mockRejectedValue(
      new OAuthSessionExpiredError(
        "Your OAuth login has expired or was revoked. Run `storyblok logout`, then `storyblok login --oauth`.",
      ),
    );
    const { getUI } = await import("../ui");
    const warn = vi.spyOn(getUI(), "warn").mockImplementation(() => {});
    const state = { oauthAccessToken: "sb_oat_old", oauthExpiresAt: inSeconds(10) };
    const provideToken = createOAuthTokenProvider("eu", state);

    await expect(provideToken()).rejects.toThrow("storyblok login");
    await expect(provideToken()).rejects.toThrow("storyblok login");

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain("storyblok login --oauth");
    warn.mockRestore();
  });

  it("should surface a session that can no longer be refreshed before the token expires", async () => {
    refreshOAuthTokens.mockRejectedValue(
      new OAuthSessionExpiredError(
        "Your OAuth login has expired or was revoked. Run `storyblok logout`, then `storyblok login --oauth`.",
      ),
    );
    const state = { oauthAccessToken: "sb_oat_old", oauthExpiresAt: inSeconds(10) };

    await expect(createOAuthTokenProvider("eu", state)()).rejects.toThrow(
      "storyblok login --oauth",
    );
  });
});
