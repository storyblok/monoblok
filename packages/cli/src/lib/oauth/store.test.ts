import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { vol } from "memfs";
import {
  clearOAuthTokens,
  getOAuthActiveRegion,
  getOAuthClientFromEnv,
  getOAuthEntry,
  hasAnyOAuthSession,
  updateOAuthEntry,
} from "./store";
import { oauthPath as resolveOAuthPath } from "../../credentials-file";

vi.mock("node:fs");
vi.mock("node:fs/promises");

const oauthPath = `${process.env.HOME}/.storyblok/oauth.json`;
const tokens = { auth_type: "oauth" as const, access_token: "a", expires_at: "x" };

describe("oauth store", () => {
  beforeEach(() => vol.reset());
  afterEach(() => {
    delete process.env.STORYBLOK_OAUTH_CLIENT_ID;
    delete process.env.STORYBLOK_OAUTH_CLIENT_SECRET;
  });

  it("should keep oauth state out of credentials.json", async () => {
    await updateOAuthEntry("eu", {
      tokens: { auth_type: "oauth", access_token: "a", expires_at: "x" },
      activeRegion: true,
    });

    // Released CLIs read credentials.json as a map of machine name to PAT entry and treat the
    // first value as the active session. An oauth section here wedges them: `logout` finds no
    // password and says "already logged out" while `login` finds a truthy entry and says
    // "already logged in", with no CLI-only way back.
    expect(vol.existsSync(`${process.env.HOME}/.storyblok/credentials.json`)).toBe(false);
    expect(vol.existsSync(`${process.env.HOME}/.storyblok/oauth.json`)).toBe(true);
  });

  it("should store sessions in a versioned file keyed by region", async () => {
    await updateOAuthEntry("eu", { tokens, spaces: [{ id: 1, region: "eu" }], activeRegion: true });

    expect(JSON.parse(vol.readFileSync(oauthPath, "utf8") as string)).toEqual({
      version: 1,
      activeRegion: "eu",
      regions: { eu: { tokens, spaces: [{ id: 1, region: "eu" }] } },
    });
  });

  it.each([
    ["an unversioned file", { oauth: { eu: { tokens } }, activeRegion: "eu" }],
    ["a file of another version", { version: 2, activeRegion: "eu", regions: { eu: { tokens } } }],
    ["a file without a region map", { version: 1, activeRegion: "eu", regions: null }],
  ])("should read %s as holding no session", async (_, content) => {
    vol.fromJSON({ [oauthPath]: JSON.stringify(content) });

    expect(await getOAuthEntry("eu")).toEqual({});
    expect(await getOAuthActiveRegion()).toBeUndefined();
    expect(await hasAnyOAuthSession()).toBe(false);
  });

  it.each([
    ["a space list that is not a list", { tokens, spaces: "x" }],
    ["a space without a numeric id", { tokens, spaces: [{ id: "1", region: "eu" }] }],
    ["a non-string access token", { tokens: { ...tokens, access_token: 42 } }],
    ["a non-string refresh token", { tokens: { ...tokens, refresh_token: 42 } }],
    ["a non-string expiry", { tokens: { ...tokens, expires_at: null } }],
    ["tokens that are not an object", { tokens: "a" }],
  ])("should read a region entry with %s as holding no session", async (_, entry) => {
    vol.fromJSON({
      [oauthPath]: JSON.stringify({ version: 1, activeRegion: "eu", regions: { eu: entry } }),
    });

    expect(await getOAuthEntry("eu")).toEqual({});
    expect(await hasAnyOAuthSession()).toBe(false);
  });

  it("should replace a file it does not recognize when a session is written", async () => {
    vol.fromJSON({ [oauthPath]: JSON.stringify({ oauth: { us: { tokens } } }) });

    await updateOAuthEntry("eu", { tokens });

    expect(JSON.parse(vol.readFileSync(oauthPath, "utf8") as string)).toEqual({
      version: 1,
      regions: { eu: { tokens } },
    });
  });

  it("should keep what it does not recognize in a file of its version when a session is written", async () => {
    const usEntry = { tokens: "written by hand" };
    const futureEntry = { tokens };
    vol.fromJSON({
      [oauthPath]: JSON.stringify({
        version: 1,
        addedLater: { a: 1 },
        regions: { us: usEntry, mars: futureEntry },
      }),
    });

    await updateOAuthEntry("eu", { tokens });

    expect(JSON.parse(vol.readFileSync(oauthPath, "utf8") as string)).toEqual({
      version: 1,
      addedLater: { a: 1 },
      regions: { us: usEntry, mars: futureEntry, eu: { tokens } },
    });
  });

  describe("with a file written by a newer CLI", () => {
    const newerFile = JSON.stringify({ version: 2, regions: { eu: { tokens } } });

    it.each([
      ["writing a session", () => updateOAuthEntry("eu", { tokens })],
      ["clearing a session", () => clearOAuthTokens("eu")],
    ])("should refuse %s and leave the file as it is", async (_, write) => {
      vol.fromJSON({ [oauthPath]: newerFile });

      await expect(write()).rejects.toThrow(
        `${resolveOAuthPath()} was written by a newer version of the Storyblok CLI. Upgrade the CLI to use it.`,
      );
      expect(vol.readFileSync(oauthPath, "utf8")).toBe(newerFile);
    });
  });

  it("should name the file and how to recover when it cannot read it", async () => {
    // A directory in the file's place makes every read fail.
    vol.fromJSON({ [`${oauthPath}/entry`]: "" });

    await expect(getOAuthEntry("eu")).rejects.toThrow(
      `Cannot read ${resolveOAuthPath()}. Make it readable for your user, or delete it to remove the OAuth login.`,
    );
  });

  it("should leave a stored PAT untouched when an oauth session is written", async () => {
    const credentials = `${process.env.HOME}/.storyblok/credentials.json`;
    const pat = { "api.storyblok.com": { login: "me@example.com", password: "pat", region: "eu" } };
    vol.fromJSON({ [credentials]: JSON.stringify(pat) });

    await updateOAuthEntry("eu", {
      tokens: { auth_type: "oauth", access_token: "a", expires_at: "x" },
    });

    expect(JSON.parse(vol.readFileSync(credentials, "utf8") as string)).toEqual(pat);
  });

  it("should round-trip an oauth entry per region", async () => {
    await updateOAuthEntry("eu", {
      tokens: {
        auth_type: "oauth",
        access_token: "a",
        refresh_token: "r",
        expires_at: "2026-07-20T00:00:00.000Z",
      },
    });
    const entry = await getOAuthEntry("eu");
    expect(entry.tokens?.access_token).toBe("a");
    expect(await getOAuthEntry("us")).toEqual({});
  });

  it("should merge patches without dropping sibling keys", async () => {
    await updateOAuthEntry("eu", {
      tokens: { auth_type: "oauth", access_token: "a", expires_at: "x" },
    });
    await updateOAuthEntry("eu", { spaces: [{ id: 1, region: "eu" }] });
    const entry = await getOAuthEntry("eu");
    expect(entry.tokens?.access_token).toBe("a");
    expect(entry.spaces).toEqual([{ id: 1, region: "eu" }]);
  });

  it("should clear tokens only for the requested region", async () => {
    await updateOAuthEntry("eu", {
      tokens: { auth_type: "oauth", access_token: "a", expires_at: "x" },
    });
    await updateOAuthEntry("us", {
      tokens: { auth_type: "oauth", access_token: "b", expires_at: "y" },
    });
    await clearOAuthTokens("eu");
    expect(await getOAuthEntry("eu")).toEqual({});
    expect((await getOAuthEntry("us")).tokens?.access_token).toBe("b");
  });

  it("should drop tokens and granted spaces when clearing a region", async () => {
    await updateOAuthEntry("eu", {
      tokens: { auth_type: "oauth", access_token: "a", expires_at: "x" },
      spaces: [{ id: 1, region: "eu" }],
    });
    await clearOAuthTokens("eu");
    const entry = await getOAuthEntry("eu");
    expect(entry.tokens).toBeUndefined();
    expect(entry.spaces).toBeUndefined();
  });

  it("should read client credentials from env vars when present", () => {
    process.env.STORYBLOK_OAUTH_CLIENT_ID = "env-id";
    process.env.STORYBLOK_OAUTH_CLIENT_SECRET = "env-secret";
    expect(getOAuthClientFromEnv()).toEqual({ client_id: "env-id", client_secret: "env-secret" });
  });

  it("should round-trip the active region pointer", async () => {
    expect(await getOAuthActiveRegion()).toBeUndefined();
    await updateOAuthEntry("us", { activeRegion: true });
    expect(await getOAuthActiveRegion()).toBe("us");
  });

  it("should ignore an active region that is not a valid region", async () => {
    await updateOAuthEntry("eu", {
      tokens: { auth_type: "oauth", access_token: "a", expires_at: "x" },
      activeRegion: true,
    });
    // Corrupt the pointer directly, bypassing the setter.
    const path = `${process.env.HOME}/.storyblok/oauth.json`;
    const stored = JSON.parse(vol.readFileSync(path, "utf8") as string);
    stored.activeRegion = "not-a-region";
    vol.fromJSON({ [path]: JSON.stringify(stored) });
    expect(await getOAuthActiveRegion()).toBeUndefined();
  });

  it("should not drop sibling region entries when setting the active region", async () => {
    await updateOAuthEntry("eu", {
      tokens: { auth_type: "oauth", access_token: "a", expires_at: "x" },
      activeRegion: true,
    });
    expect((await getOAuthEntry("eu")).tokens?.access_token).toBe("a");
    expect(await getOAuthActiveRegion()).toBe("eu");
  });

  it("should clear the active region pointer when its region is logged out", async () => {
    await updateOAuthEntry("eu", {
      tokens: { auth_type: "oauth", access_token: "a", expires_at: "x" },
      activeRegion: true,
    });
    await clearOAuthTokens("eu");
    expect(await getOAuthActiveRegion()).toBeUndefined();
  });

  it("should keep the active region pointer when a different region is logged out", async () => {
    await updateOAuthEntry("eu", {
      tokens: { auth_type: "oauth", access_token: "a", expires_at: "x" },
    });
    await updateOAuthEntry("us", {
      tokens: { auth_type: "oauth", access_token: "b", expires_at: "y" },
    });
    await updateOAuthEntry("us", { activeRegion: true });
    await clearOAuthTokens("eu");
    expect(await getOAuthActiveRegion()).toBe("us");
  });
});
