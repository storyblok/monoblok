import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { vol } from "memfs";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";

import "../../index";
import { logoutCommand } from "./index";
import { getOAuthEntry, updateOAuthEntry } from "../../lib/oauth/store";
import { getUI } from "../../lib/ui";
import { OAUTH_CLIENT_ID, OAUTH_CLIENT_SECRET } from "../../lib/oauth/constants";

vi.mock("node:fs");
vi.mock("node:fs/promises");
// The shared test setup mocks `session()` (defaulting to a logged-in PAT session). Logout
// needs the real session logic here so `authType` becomes 'oauth' and `clearOAuthSession`
// genuinely clears the store, matching the technique used in `src/session.oauth.test.ts`.
vi.unmock("../../session");

const captureOutput = () => ({
  ok: vi.spyOn(getUI(), "ok").mockImplementation(() => {}),
  warn: vi.spyOn(getUI(), "warn").mockImplementation(() => {}),
});

const revokeRequests: string[] = [];
const server = setupServer(
  // RFC 7009 revoke: always 200 with an empty body.
  http.post("https://mapi.storyblok.com/oauth/revoke", async ({ request }) => {
    revokeRequests.push(await request.text());
    return new HttpResponse(null, { status: 200 });
  }),
);

beforeAll(() => server.listen());
afterAll(() => server.close());

describe("logout with an oauth session", () => {
  beforeEach(() => {
    vol.reset();
    vi.resetModules();
    server.resetHandlers();
    revokeRequests.length = 0;
    delete process.env.STORYBLOK_LOGIN;
    delete process.env.STORYBLOK_TOKEN;
    delete process.env.STORYBLOK_REGION;
    // Override the baked-in client so the revoke assertions read against fixed values.
    process.env.STORYBLOK_OAUTH_CLIENT_ID = "id";
    process.env.STORYBLOK_OAUTH_CLIENT_SECRET = "secret";
    vol.fromJSON({
      [`${process.env.HOME}/.storyblok/oauth.json`]: JSON.stringify({
        version: 1,
        regions: {
          eu: {
            tokens: {
              auth_type: "oauth",
              access_token: "sb_oat_x",
              refresh_token: "sb_ort_x",
              expires_at: "2026-07-20T12:00:00.000Z",
            },
            spaces: [{ id: 5, region: "eu" }],
          },
        },
      }),
    });
  });
  afterEach(() => {
    vol.reset();
    vi.restoreAllMocks();
    delete process.env.STORYBLOK_LOGIN;
    delete process.env.STORYBLOK_TOKEN;
    delete process.env.STORYBLOK_REGION;
    delete process.env.STORYBLOK_OAUTH_CLIENT_ID;
    delete process.env.STORYBLOK_OAUTH_CLIENT_SECRET;
  });

  it("should clear the stored oauth section", async () => {
    await logoutCommand.parseAsync(["node", "test"]);
    expect(await getOAuthEntry("eu")).toEqual({});
  });

  it("should revoke the refresh token server-side before clearing the session", async () => {
    await logoutCommand.parseAsync(["node", "test"]);

    expect(revokeRequests).toHaveLength(1);
    const body = new URLSearchParams(revokeRequests[0]);
    expect(body.get("token")).toBe("sb_ort_x");
    expect(body.get("client_id")).toBe("id");
    expect(body.get("client_secret")).toBe("secret");
    expect(await getOAuthEntry("eu")).toEqual({});
  });

  it("should still clear the local session when revocation fails", async () => {
    server.use(
      http.post(
        "https://mapi.storyblok.com/oauth/revoke",
        () => new HttpResponse(null, { status: 500 }),
      ),
    );

    await logoutCommand.parseAsync(["node", "test"]);

    expect(await getOAuthEntry("eu")).toEqual({});
  });

  it("should revoke with the baked-in client when no override is configured", async () => {
    delete process.env.STORYBLOK_OAUTH_CLIENT_ID;
    delete process.env.STORYBLOK_OAUTH_CLIENT_SECRET;

    await logoutCommand.parseAsync(["node", "test"]);

    expect(revokeRequests).toHaveLength(1);
    const body = new URLSearchParams(revokeRequests[0]);
    expect(body.get("client_id")).toBe(OAUTH_CLIENT_ID);
    expect(body.get("client_secret")).toBe(OAUTH_CLIENT_SECRET);
    expect(await getOAuthEntry("eu")).toEqual({});
  });

  describe("when another credential still logs the CLI in", () => {
    const tokens = { auth_type: "oauth" as const, access_token: "sb_oat_us", expires_at: "x" };

    it("should report a successful logout when nothing else is left", async () => {
      const output = captureOutput();

      await logoutCommand.parseAsync(["node", "test"]);

      expect(output.ok).toHaveBeenCalledWith(expect.stringContaining("logged out"), true);
      expect(output.warn).not.toHaveBeenCalled();
    });

    it("should name the oauth session a removed personal access token shadowed", async () => {
      vol.fromJSON({
        [`${process.env.HOME}/.storyblok/credentials.json`]: JSON.stringify({
          "api.storyblok.com": { login: "me@example.com", password: "pat", region: "eu" },
        }),
      });
      const output = captureOutput();

      await logoutCommand.parseAsync(["node", "test"]);

      expect(output.ok).not.toHaveBeenCalled();
      expect(output.warn).toHaveBeenLastCalledWith(
        expect.stringMatching(/still logged in with an OAuth session \(eu\).*storyblok logout/),
      );
    });

    it("should name the oauth session of another region", async () => {
      await updateOAuthEntry("us", { tokens });
      const output = captureOutput();

      await logoutCommand.parseAsync(["node", "test"]);

      expect(await getOAuthEntry("eu")).toEqual({});
      expect(output.ok).not.toHaveBeenCalled();
      expect(output.warn).toHaveBeenLastCalledWith(
        expect.stringMatching(/still logged in with an OAuth session \(us\)/),
      );
    });

    it("should tell the user to unset credential environment variables", async () => {
      process.env.STORYBLOK_LOGIN = "me@example.com";
      process.env.STORYBLOK_TOKEN = "pat";
      process.env.STORYBLOK_REGION = "eu";
      const output = captureOutput();

      await logoutCommand.parseAsync(["node", "test"]);

      expect(output.ok).not.toHaveBeenCalled();
      expect(output.warn).toHaveBeenLastCalledWith(
        expect.stringMatching(/STORYBLOK_TOKEN environment variables.*Unset/),
      );
    });
  });

  describe("with --region", () => {
    const usTokens = {
      auth_type: "oauth" as const,
      access_token: "sb_oat_us",
      refresh_token: "sb_ort_us",
      expires_at: "2026-07-20T12:00:00.000Z",
    };

    it("should log out of that region's OAuth session and keep the others", async () => {
      await updateOAuthEntry("us", { tokens: usTokens });
      const usRevokes: string[] = [];
      server.use(
        http.post("https://api-us.storyblok.com/oauth/revoke", async ({ request }) => {
          usRevokes.push(await request.text());
          return new HttpResponse(null, { status: 200 });
        }),
      );
      captureOutput();

      await logoutCommand.parseAsync(["node", "test", "--region", "us"]);

      expect(await getOAuthEntry("us")).toEqual({});
      expect((await getOAuthEntry("eu")).tokens?.access_token).toBe("sb_oat_x");
      expect(usRevokes).toHaveLength(1);
      expect(usRevokes[0]).toContain("token=sb_ort_us");
      expect(revokeRequests).toEqual([]);
    });

    it("should refuse a region without a session instead of logging out of another one", async () => {
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      captureOutput();

      await logoutCommand.parseAsync(["node", "test", "--region", "ca"]);

      expect((await getOAuthEntry("eu")).tokens?.access_token).toBe("sb_oat_x");
      expect(revokeRequests).toEqual([]);
      expect(errors.mock.calls.flat().join("\n")).toMatch(/no login in region Canada \(ca\)/i);
    });
  });
});
