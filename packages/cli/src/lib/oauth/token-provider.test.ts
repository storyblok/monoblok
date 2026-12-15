import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { vol } from "memfs";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { inSeconds, seedOAuthSession } from "../../../test/oauth";
import type { OAuthTokens } from "./store";
import { readOAuthSession } from "./store";
import { createOAuthTokenProvider, OAuthLoginEndedError } from "./token-provider";

vi.mock("node:fs");
vi.mock("node:fs/promises");

const TOKEN_ENDPOINT = "https://mapi.storyblok.com/oauth/token";
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const tokenEndpoint = (response: () => Response): { calls: number } => {
  const counter = { calls: 0 };
  server.use(
    http.post(TOKEN_ENDPOINT, () => {
      counter.calls++;
      return response();
    }),
  );
  return counter;
};

const renewsTo = (accessToken: string) => () =>
  HttpResponse.json({
    access_token: accessToken,
    refresh_token: "sb_ort_renewed",
    token_type: "bearer",
    expires_in: 900,
  });

// Seeds the login and builds the provider from it, as a command does.
const providerFor = async (tokens: Partial<OAuthTokens>) => {
  seedOAuthSession({ tokens });
  const session = await readOAuthSession();
  if (!session) {
    throw new Error("The seeded login did not load.");
  }
  return createOAuthTokenProvider(session);
};

const failureOf = (promise: Promise<unknown>): Promise<Error> =>
  promise.then(
    () => {
      throw new Error("Expected the provider to fail.");
    },
    (error: Error) => error,
  );

describe("OAuth token provider", () => {
  beforeEach(() => vol.reset());
  afterEach(() => vi.useRealTimers());

  it("should serve the token without renewing it while it is valid for more than a minute", async () => {
    const endpoint = tokenEndpoint(renewsTo("sb_oat_renewed"));
    const provideToken = await providerFor({ expires_at: inSeconds(61) });

    await expect(provideToken({})).resolves.toBe("sb_oat_current");
    expect(endpoint.calls).toBe(0);
  });

  it("should renew the token within a minute of its expiry and store the rotated tokens", async () => {
    tokenEndpoint(renewsTo("sb_oat_renewed"));
    const provideToken = await providerFor({ expires_at: inSeconds(59) });

    await expect(provideToken({})).resolves.toBe("sb_oat_renewed");
    expect((await readOAuthSession())?.tokens).toMatchObject({
      access_token: "sb_oat_renewed",
      refresh_token: "sb_ort_renewed",
    });
  });

  it("should renew once for concurrent requests", async () => {
    const endpoint = tokenEndpoint(renewsTo("sb_oat_renewed"));
    const provideToken = await providerFor({ expires_at: inSeconds(30) });

    const tokens = await Promise.all(Array.from({ length: 5 }, () => provideToken({})));

    expect(tokens).toEqual(Array(5).fill("sb_oat_renewed"));
    expect(endpoint.calls).toBe(1);
  });

  it("should use the tokens another process renewed instead of renewing them again", async () => {
    const endpoint = tokenEndpoint(renewsTo("sb_oat_mine"));
    const provideToken = await providerFor({ expires_at: inSeconds(30) });
    seedOAuthSession({ tokens: { access_token: "sb_oat_theirs", expires_at: inSeconds(900) } });

    await expect(provideToken({})).resolves.toBe("sb_oat_theirs");
    expect(endpoint.calls).toBe(0);
  });

  describe("when Storyblok refuses the renewal", () => {
    it.each([
      ["invalid_grant", 400],
      ["invalid_client", 401],
      ["unauthorized_client", 400],
      ["invalid_scope", 400],
      ["unsupported_grant_type", 400],
      ["invalid_request", 400],
    ])("should end the login on %s", async (code, status) => {
      tokenEndpoint(() => HttpResponse.json({ error: code }, { status }));
      const provideToken = await providerFor({ expires_at: inSeconds(30) });

      const error = await failureOf(provideToken({}));

      expect(error).toBeInstanceOf(OAuthLoginEndedError);
      expect(error.message).toContain(code);
      expect(error.message).toContain(
        "Run `storyblok logout`, then `storyblok login --oauth --region eu`.",
      );
    });

    it("should strip control characters from Storyblok's reason", async () => {
      tokenEndpoint(() =>
        HttpResponse.json(
          { error: "invalid_grant", error_description: "gone\u001b[2J" },
          { status: 400 },
        ),
      );
      const provideToken = await providerFor({ expires_at: inSeconds(30) });

      const error = await failureOf(provideToken({}));

      expect(error.message).toContain("gone");
      expect(error.message).not.toContain("\u001b");
    });

    it("should fail later requests with the same error without asking Storyblok again", async () => {
      const endpoint = tokenEndpoint(() =>
        HttpResponse.json({ error: "invalid_grant" }, { status: 400 }),
      );
      const provideToken = await providerFor({ expires_at: inSeconds(30) });

      const first = await failureOf(provideToken({}));
      const second = await failureOf(provideToken({}));

      expect(second).toBe(first);
      expect(endpoint.calls).toBe(1);
    });
  });

  describe("when the renewal fails temporarily", () => {
    it.each([
      ["a server error", () => new HttpResponse("Bad Gateway", { status: 502 })],
      ["a rate limit", () => new HttpResponse("Too Many Requests", { status: 429 })],
      ["a timeout", () => HttpResponse.json({ error: "timeout" }, { status: 408 })],
      ["a client error without an OAuth code", () => HttpResponse.json({}, { status: 400 })],
      ["a network error", () => HttpResponse.error()],
    ])("should keep serving the current token after %s until it expires", async (_, response) => {
      tokenEndpoint(response);
      const provideToken = await providerFor({ expires_at: inSeconds(30) });

      await expect(provideToken({})).resolves.toBe("sb_oat_current");
    });

    it("should fail once the token expired, without ending the login", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      tokenEndpoint(() => new HttpResponse("Service Unavailable", { status: 503 }));
      const provideToken = await providerFor({ expires_at: inSeconds(30) });
      vi.setSystemTime(Date.now() + 31_000);

      const error = await failureOf(provideToken({}));

      expect(error).not.toBeInstanceOf(OAuthLoginEndedError);
      expect(error.message).toMatch(/could not renew the OAuth login .*temporary.*try again/i);

      tokenEndpoint(renewsTo("sb_oat_renewed"));
      await expect(provideToken({})).resolves.toBe("sb_oat_renewed");
    });
  });

  describe('when the login has no refresh token ("Stay connected" was off)', () => {
    it("should serve the token until it expires without asking Storyblok", async () => {
      const endpoint = tokenEndpoint(renewsTo("sb_oat_renewed"));
      const provideToken = await providerFor({
        refresh_token: undefined,
        expires_at: inSeconds(5),
      });

      await expect(provideToken({})).resolves.toBe("sb_oat_current");
      expect(endpoint.calls).toBe(0);
    });

    it("should end the login once the token expired", async () => {
      const provideToken = await providerFor({
        refresh_token: undefined,
        expires_at: inSeconds(-1),
      });

      const error = await failureOf(provideToken({}));

      expect(error).toBeInstanceOf(OAuthLoginEndedError);
      expect(error.message).toContain('authorized without "Stay connected"');
      expect(error.message).toContain(
        "Run `storyblok logout`, then `storyblok login --oauth --region eu`",
      );
    });
  });

  describe("when the API rejects the token", () => {
    it("should hand out the tokens another process rotated to", async () => {
      const endpoint = tokenEndpoint(renewsTo("sb_oat_mine"));
      const provideToken = await providerFor({});
      seedOAuthSession({ tokens: { access_token: "sb_oat_rotated" } });

      await expect(provideToken({ rejectedToken: "sb_oat_current" })).resolves.toBe(
        "sb_oat_rotated",
      );
      expect(endpoint.calls).toBe(0);
    });

    it("should renew a stored token that is still valid", async () => {
      tokenEndpoint(renewsTo("sb_oat_renewed"));
      const provideToken = await providerFor({});

      await expect(provideToken({ rejectedToken: "sb_oat_current" })).resolves.toBe(
        "sb_oat_renewed",
      );
    });

    it("should end a login without a refresh token as revoked", async () => {
      const provideToken = await providerFor({ refresh_token: undefined });

      const error = await failureOf(provideToken({ rejectedToken: "sb_oat_current" }));

      expect(error).toBeInstanceOf(OAuthLoginEndedError);
      expect(error.message).toContain("revoked or is no longer valid");
    });
  });
});
