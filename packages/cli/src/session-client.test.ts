import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { vol } from "memfs";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";

vi.mock("node:fs");
vi.mock("node:fs/promises");
// The shared test harness mocks session() to a static PAT state; these tests load a
// real OAuth session from disk.
vi.unmock("./session");

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const OAUTH_FILE = `${process.env.HOME}/.storyblok/oauth.json`;
const inMinutes = (minutes: number): string =>
  new Date(Date.now() + minutes * 60_000).toISOString();

const storeTokens = (accessToken: string, refreshToken: string): void => {
  vol.fromJSON({
    [OAUTH_FILE]: JSON.stringify({
      oauth: {
        activeRegion: "eu",
        eu: {
          tokens: {
            auth_type: "oauth",
            access_token: accessToken,
            refresh_token: refreshToken,
            expires_at: inMinutes(10),
          },
          spaces: [],
        },
      },
    }),
  });
};

const readStoredAccessToken = (): string =>
  JSON.parse(vol.readFileSync(OAUTH_FILE, "utf8") as string).oauth.eu.tokens.access_token;

const acceptOnlyToken = (validToken: string) =>
  http.get("https://mapi.storyblok.com/v1/spaces/5", ({ request }) =>
    request.headers.get("authorization") === `Bearer ${validToken}`
      ? HttpResponse.json({ space: { id: 5 } })
      : HttpResponse.json({ error: "Unauthorized" }, { status: 401 }),
  );

const countTokenExchanges = (response: () => Response): { count: number } => {
  const calls = { count: 0 };
  server.use(
    http.post("https://mapi.storyblok.com/oauth/token", () => {
      calls.count++;
      return response();
    }),
  );
  return calls;
};

const connectSessionClient = async () => {
  const { session } = await import("./session");
  const { configureMapiClientForSession } = await import("./session-client");
  const { getMapiClient } = await import("./api");
  await session().initializeSession();
  configureMapiClientForSession(session().state);
  return getMapiClient();
};

describe("OAuth session client", () => {
  beforeEach(() => {
    vol.reset();
    vi.resetModules();
    delete process.env.STORYBLOK_LOGIN;
    delete process.env.STORYBLOK_TOKEN;
    delete process.env.STORYBLOK_REGION;
  });

  describe("when the API rejects the access token", () => {
    it("should retry with the token another process rotated to", async () => {
      storeTokens("sb_oat_old", "sb_ort_old");
      const client = await connectSessionClient();
      storeTokens("sb_oat_rotated", "sb_ort_rotated");
      server.use(acceptOnlyToken("sb_oat_rotated"));
      const exchanges = countTokenExchanges(() =>
        HttpResponse.json({ error: "invalid_grant" }, { status: 400 }),
      );

      const result = await client.spaces.get({ path: { space_id: 5 } });

      expect(result.error).toBeUndefined();
      expect(exchanges.count).toBe(0);
    });

    it("should refresh once for concurrent requests when the stored token was rejected", async () => {
      storeTokens("sb_oat_revoked", "sb_ort_current");
      const client = await connectSessionClient();
      server.use(acceptOnlyToken("sb_oat_new"));
      const exchanges = countTokenExchanges(() =>
        HttpResponse.json({
          access_token: "sb_oat_new",
          refresh_token: "sb_ort_new",
          token_type: "bearer",
          expires_in: 900,
        }),
      );

      const results = await Promise.all(
        Array.from({ length: 5 }, () => client.spaces.get({ path: { space_id: 5 } })),
      );

      expect(results.map((result) => result.error)).toEqual(Array(5).fill(undefined));
      expect(exchanges.count).toBe(1);
      expect(readStoredAccessToken()).toBe("sb_oat_new");
    });

    it("should ask for a new login when the session can no longer be refreshed", async () => {
      storeTokens("sb_oat_revoked", "sb_ort_revoked");
      const client = await connectSessionClient();
      server.use(acceptOnlyToken("sb_oat_new"));
      countTokenExchanges(() => HttpResponse.json({ error: "invalid_grant" }, { status: 400 }));
      const { getUI } = await import("./lib/ui");
      vi.spyOn(getUI(), "warn").mockImplementation(() => {});

      await expect(
        client.spaces.get({ path: { space_id: 5 }, throwOnError: true }),
      ).rejects.toThrow("Please run `storyblok login` again");
    });
  });
});
