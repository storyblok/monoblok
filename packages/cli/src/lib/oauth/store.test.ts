import { beforeEach, describe, expect, it, vi } from "vitest";
import { vol } from "memfs";
import { seedOAuthSession } from "../../../test/oauth";
import { credentialsPath, oauthPath } from "../../credentials-file";
import {
  deleteOAuthSession,
  hasOAuthSession,
  readOAuthSession,
  withOAuthLock,
  writeOAuthSession,
} from "./store";

vi.mock("node:fs");
vi.mock("node:fs/promises");

const session = {
  region: "us" as const,
  tokens: { access_token: "a", refresh_token: "r", expires_at: "2026-12-01T10:00:00.000Z" },
  spaces: [{ id: 1, region: "us" }],
};

const readFileJson = (path: string): unknown =>
  JSON.parse(vol.readFileSync(path, "utf8") as string);

describe("oauth store", () => {
  beforeEach(() => vol.reset());

  it("should store one login in a versioned oauth.json and leave credentials.json alone", async () => {
    const pat = { "api.storyblok.com": { login: "me@example.com", password: "pat", region: "eu" } };
    vol.fromJSON({ [credentialsPath()]: JSON.stringify(pat) });

    await withOAuthLock(() => writeOAuthSession(session));

    expect(readFileJson(oauthPath())).toEqual({ version: 1, ...session });
    expect(readFileJson(credentialsPath())).toEqual(pat);
    expect(await readOAuthSession()).toEqual(session);
  });

  it.each([
    ["null", null],
    ["a file of another version", { version: 2, ...session }],
    ["an unversioned file", session],
    ["a file holding a session per region", { version: 1, regions: { eu: session } }],
    ["a file without tokens", { version: 1, region: "eu", spaces: [] }],
    ["a file for an unknown region", { ...session, version: 1, region: "mars" }],
  ])("should read %s as holding no login", async (_, content) => {
    vol.fromJSON({ [oauthPath()]: JSON.stringify(content) });

    expect(await readOAuthSession()).toBeUndefined();
    expect(await hasOAuthSession()).toBe(false);
  });

  describe("when oauth.json cannot be read", () => {
    // A directory in the file's place makes every read fail.
    beforeEach(() => vol.fromJSON({ [`${oauthPath()}/entry`]: "" }));

    it("should name the file and how to recover", async () => {
      await expect(readOAuthSession()).rejects.toThrow(
        `Cannot read ${oauthPath()}. Make it readable for your user, or delete it to remove the OAuth login.`,
      );
    });

    it("should report no login to callers that must not fail on it", async () => {
      expect(await hasOAuthSession()).toBe(false);
    });
  });

  it("should hand over the login, then delete it", async () => {
    seedOAuthSession({ region: "us" });

    const region = await deleteOAuthSession(async (session) => session?.region);

    expect(region).toBe("us");
    expect(vol.existsSync(oauthPath())).toBe(false);
    await expect(deleteOAuthSession(async (session) => session)).resolves.toBeUndefined();
  });
});
