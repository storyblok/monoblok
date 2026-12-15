import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { vol } from "memfs";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import open from "open";
import { oauthPath } from "../../credentials-file";
import { OAUTH_LOGIN_SCOPES } from "./constants";
import { performOAuthLogin } from "./login-flow";
import { startCallbackServer } from "./server";
import { readOAuthSession } from "./store";

vi.mock("node:fs");
vi.mock("node:fs/promises");
vi.mock("open", () => ({ default: vi.fn(async () => undefined) }));
vi.mock("../ui", () => ({ getUI: () => ({ info: vi.fn(), warn: vi.fn() }) }));
vi.mock("./server", () => ({
  startCallbackServer: vi.fn(async () => ({ callback: Promise.resolve({ code: "auth-code" }) })),
}));

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const grantsSpaces = (spaces: { id: number; region: string }[]) =>
  http.get("https://mapi.storyblok.com/v1/oauth/grant", () =>
    HttpResponse.json({ grant: { scopes: ["stories:read"], spaces } }),
  );

describe("performOAuthLogin", () => {
  beforeEach(() => {
    vol.reset();
    vi.mocked(open).mockClear();
    server.use(
      http.post("https://mapi.storyblok.com/oauth/token", () =>
        HttpResponse.json({ access_token: "at", refresh_token: "rt", expires_in: 900 }),
      ),
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("should store the login with its tokens and granted spaces, replacing an unknown file", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T10:00:00.000Z"));
    vol.fromJSON({ [oauthPath()]: JSON.stringify({ version: 2, logins: [] }) });
    server.use(grantsSpaces([{ id: 5, region: "eu" }]));

    await performOAuthLogin("eu");

    expect(await readOAuthSession()).toEqual({
      region: "eu",
      tokens: { access_token: "at", refresh_token: "rt", expires_at: "2026-12-01T10:15:00.000Z" },
      spaces: [{ id: 5, region: "eu" }],
    });
  });

  it("should authorize with PKCE, the configured client and the full CLI scope set", async () => {
    vi.stubEnv("STORYBLOK_OAUTH_CLIENT_ID", "env-cid");
    vi.stubEnv("STORYBLOK_OAUTH_CLIENT_SECRET", "env-secret");
    server.use(grantsSpaces([]));

    await performOAuthLogin("eu");

    const url = new URL(vi.mocked(open).mock.calls[0][0]);
    expect(`${url.origin}${url.pathname}`).toBe("https://mapi.storyblok.com/oauth/init");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: "env-cid",
      redirect_uri: "http://localhost:4900/oauth/callback",
      response_type: "code",
      scope: OAUTH_LOGIN_SCOPES.join(" "),
      code_challenge_method: "S256",
    });
    expect(url.searchParams.get("code_challenge")).toBeTruthy();
    expect(url.searchParams.get("state")).toBeTruthy();
  });

  it("should still complete the login when the browser cannot be opened", async () => {
    vi.mocked(open).mockRejectedValueOnce(new Error("no browser available"));
    server.use(grantsSpaces([]));

    await performOAuthLogin("eu");

    expect((await readOAuthSession())?.tokens.access_token).toBe("at");
  });

  it("should not open a browser when the callback port cannot be bound", async () => {
    vi.mocked(startCallbackServer).mockRejectedValueOnce(new Error("Port 4900 is already in use"));

    await expect(performOAuthLogin("eu")).rejects.toThrow("already in use");
    expect(open).not.toHaveBeenCalled();
  });

  it("should store nothing when Storyblok does not say which spaces the login covers", async () => {
    server.use(
      http.get("https://mapi.storyblok.com/v1/oauth/grant", () =>
        HttpResponse.json({ grant: { scopes: [] } }),
      ),
    );

    await expect(performOAuthLogin("eu")).rejects.toThrow("did not say which spaces");
    expect(await readOAuthSession()).toBeUndefined();
  });
});
