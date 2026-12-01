// Integration coverage for the OAuth credential the shared preAction hook hands to the
// mapi client (see program.ts). The hook passes a provider rather than a token string,
// so the assertions here resolve that provider the way a request would.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { vol } from "memfs";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";

vi.mock("node:fs");
vi.mock("node:fs/promises");
// The shared test harness (test/setup.ts) mocks session() to a static logged-in PAT
// state. This suite needs the real session/oauth-store logic to load an expiring
// OAuth session from disk, so unmock it here, matching session.oauth.test.ts.
vi.unmock("./session");
// Capture the credential the mapi client is initialized with, without hitting the
// network via the real management-api-client.
vi.mock("./api", () => ({
  getMapiClient: vi.fn(),
}));

const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const seedExpiringOAuthSession = (
  expiresAt = "2020-01-01T00:00:00.000Z",
  { refreshToken = "sb_ort_old" }: { refreshToken?: string } = {},
) => {
  vol.fromJSON({
    [`${process.env.HOME}/.storyblok/oauth.json`]: JSON.stringify({
      version: 1,
      regions: {
        eu: {
          tokens: {
            auth_type: "oauth",
            access_token: "sb_oat_old",
            ...(refreshToken ? { refresh_token: refreshToken } : {}),
            expires_at: expiresAt,
          },
          spaces: [{ id: 5, region: "eu" }],
        },
      },
    }),
  });
};

const resolveProvidedToken = async (): Promise<string> => {
  const { getMapiClient } = await import("./api");
  const oauthToken = vi.mocked(getMapiClient).mock.lastCall?.[0]?.oauthToken;
  if (typeof oauthToken !== "function") {
    throw new TypeError("The mapi client was not given an OAuth token provider.");
  }
  return oauthToken({});
};

describe("program preAction OAuth refresh", () => {
  beforeEach(() => {
    vol.reset();
    vi.resetModules();
    // vi.resetModules() clears the dynamic-import cache, but the `./api` mock factory's
    // vi.fn() call history is tracked separately and survives it; clear it explicitly so
    // each test starts from zero calls.
    vi.clearAllMocks();
    delete process.env.STORYBLOK_LOGIN;
    delete process.env.STORYBLOK_TOKEN;
    delete process.env.STORYBLOK_REGION;
    process.env.STORYBLOK_OAUTH_CLIENT_ID = "cid";
    process.env.STORYBLOK_OAUTH_CLIENT_SECRET = "secret";
  });
  afterEach(() => {
    vol.reset();
    delete process.env.STORYBLOK_OAUTH_CLIENT_ID;
    delete process.env.STORYBLOK_OAUTH_CLIENT_SECRET;
  });

  it("should refresh an expiring OAuth token when the credential is resolved", async () => {
    seedExpiringOAuthSession();
    server.use(
      http.post("https://mapi.storyblok.com/oauth/token", () =>
        HttpResponse.json({
          access_token: "sb_oat_new",
          refresh_token: "sb_ort_new",
          token_type: "bearer",
          expires_in: 900,
          scope: "stories:read offline_access",
        }),
      ),
    );

    const { getMapiClient } = await import("./api");
    const { getProgram } = await import("./program");
    const program = getProgram();
    program.command("oauth-test-refresh").action(() => {});

    await program.parseAsync(["node", "test", "oauth-test-refresh"]);

    expect(getMapiClient).toHaveBeenCalledWith(
      expect.objectContaining({ oauthToken: expect.any(Function), region: "eu" }),
    );
    await expect(resolveProvidedToken()).resolves.toBe("sb_oat_new");

    // The rotated tokens are persisted before use.
    const { getOAuthEntry } = await import("./lib/oauth/store");
    const entry = await getOAuthEntry("eu");
    expect(entry.tokens?.access_token).toBe("sb_oat_new");
    expect(entry.tokens?.refresh_token).toBe("sb_ort_new");
  });

  it("should keep using the current token while the token endpoint is unavailable", async () => {
    seedExpiringOAuthSession(new Date(Date.now() + 30_000).toISOString());
    server.use(
      http.post("https://mapi.storyblok.com/oauth/token", () =>
        HttpResponse.json({ error: "server_error" }, { status: 503 }),
      ),
    );

    const { getProgram } = await import("./program");
    const program = getProgram();
    program.command("oauth-test-refresh-unavailable").action(() => {});

    await program.parseAsync(["node", "test", "oauth-test-refresh-unavailable"]);

    await expect(resolveProvidedToken()).resolves.toBe("sb_oat_old");
  });

  it("should refresh in the background before the token comes close to expiring", async () => {
    seedExpiringOAuthSession(new Date(Date.now() + 150_000).toISOString());
    server.use(
      http.post("https://mapi.storyblok.com/oauth/token", () =>
        HttpResponse.json({
          access_token: "sb_oat_new",
          refresh_token: "sb_ort_new",
          token_type: "bearer",
          expires_in: 900,
        }),
      ),
    );

    const { getProgram } = await import("./program");
    const program = getProgram();
    program.command("oauth-test-background-refresh").action(() => {});

    await program.parseAsync(["node", "test", "oauth-test-background-refresh"]);

    await expect(resolveProvidedToken()).resolves.toBe("sb_oat_old");
    const { getOAuthEntry } = await import("./lib/oauth/store");
    await vi.waitFor(async () =>
      expect((await getOAuthEntry("eu")).tokens?.access_token).toBe("sb_oat_new"),
    );
  });

  it("should not refresh for a command that never resolves the credential", async () => {
    seedExpiringOAuthSession();
    let tokenEndpointCalls = 0;
    server.use(
      http.post("https://mapi.storyblok.com/oauth/token", () => {
        tokenEndpointCalls += 1;
        return HttpResponse.json({
          access_token: "sb_oat_new",
          refresh_token: "sb_ort_new",
          token_type: "bearer",
          expires_in: 900,
        });
      }),
    );

    const { getProgram } = await import("./program");
    const program = getProgram();
    program.command("oauth-test-no-request").action(() => {});

    await program.parseAsync(["node", "test", "oauth-test-no-request"]);

    expect(tokenEndpointCalls).toBe(0);
  });

  it("should surface the re-login guidance when the refresh fails", async () => {
    seedExpiringOAuthSession();
    server.use(
      http.post("https://mapi.storyblok.com/oauth/token", () =>
        HttpResponse.json({ error: "invalid_grant" }, { status: 400 }),
      ),
    );

    const { getProgram } = await import("./program");
    const program = getProgram();
    let actionRan = false;
    program.command("oauth-test-refresh-fail").action(() => {
      actionRan = true;
    });

    // A failing refresh must not reject the command run itself; commands that don't
    // need auth still work, and the failure surfaces where the credential is used.
    await expect(
      program.parseAsync(["node", "test", "oauth-test-refresh-fail"]),
    ).resolves.not.toThrow();
    expect(actionRan).toBe(true);

    await expect(resolveProvidedToken()).rejects.toThrow(
      /`storyblok logout`, then `storyblok login --oauth --region eu`/,
    );
  });

  describe("when the login has no refresh token", () => {
    const inSeconds = (seconds: number): string =>
      new Date(Date.now() + seconds * 1000).toISOString();

    const countTokenEndpointCalls = (): { calls: number } => {
      const counter = { calls: 0 };
      server.use(
        http.post("https://mapi.storyblok.com/oauth/token", () => {
          counter.calls += 1;
          return HttpResponse.json({ error: "invalid_request" }, { status: 400 });
        }),
      );
      return counter;
    };

    const runCommand = async (name: string): Promise<void> => {
      const { getProgram } = await import("./program");
      const program = getProgram();
      program.command(name).action(() => {});
      await program.parseAsync(["node", "test", name]);
    };

    it("should keep serving the token until it actually expires", async () => {
      seedExpiringOAuthSession(inSeconds(30), { refreshToken: "" });
      const tokenEndpoint = countTokenEndpointCalls();

      await runCommand("oauth-test-no-refresh-token-expiring");

      await expect(resolveProvidedToken()).resolves.toBe("sb_oat_old");
      expect(tokenEndpoint.calls).toBe(0);
    });

    it("should not try to refresh or warn on requests before the token expires", async () => {
      seedExpiringOAuthSession(inSeconds(120), { refreshToken: "" });
      const { getUI } = await import("./lib/ui");
      const warn = vi.spyOn(getUI(), "warn");
      const { getLogger } = await import("./lib/logger/logger");
      const logWarn = vi.spyOn(getLogger(), "warn");
      const lockPath = `${process.env.HOME}/.storyblok/oauth.json.lock`;
      const { fs } = await import("memfs");
      const mkdir = vi.spyOn(fs.promises, "mkdir");

      await runCommand("oauth-test-no-refresh-token-background");
      for (let request = 0; request < 3; request++) {
        await expect(resolveProvidedToken()).resolves.toBe("sb_oat_old");
      }

      expect(mkdir.mock.calls.filter(([path]) => path === lockPath)).toEqual([]);
      expect(warn).not.toHaveBeenCalled();
      expect(logWarn).not.toHaveBeenCalled();
    });

    it('should name the missing "Stay connected" and the remedy once the token expires', async () => {
      seedExpiringOAuthSession(inSeconds(-1), { refreshToken: "" });

      await runCommand("oauth-test-no-refresh-token-expired");

      const rejection = resolveProvidedToken();
      await expect(rejection).rejects.toThrow(/Stay connected/);
      await expect(rejection).rejects.toThrow(
        /`storyblok logout`, then `storyblok login --oauth --region eu`/,
      );
    });
  });
});
