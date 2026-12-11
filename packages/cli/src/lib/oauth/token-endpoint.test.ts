import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { exchangeToken, revokeToken } from "./token-endpoint";

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const tokenEndpointResponds = (response: () => Response) =>
  server.use(http.post("https://mapi.storyblok.com/oauth/token", response));

const failureOf = (promise: Promise<unknown>): Promise<Error | undefined> =>
  promise.then(
    () => undefined,
    (failure: Error) => failure,
  );

const timesOut = () =>
  vi
    .spyOn(AbortSignal, "timeout")
    .mockReturnValue(
      AbortSignal.abort(new DOMException("The operation timed out.", "TimeoutError")),
    );

const completeLogin = () => exchangeToken("eu", { grant_type: "authorization_code", code: "abc" });

describe("exchangeToken", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("should date the expiry of the tokens from the exchange", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T10:00:00.000Z"));
    tokenEndpointResponds(() =>
      HttpResponse.json({ access_token: "at", refresh_token: "rt", expires_in: 900 }),
    );

    expect(await completeLogin()).toEqual({
      access_token: "at",
      refresh_token: "rt",
      expires_at: "2026-12-01T10:15:00.000Z",
    });
  });

  it("should call a response without tokens unexpected", async () => {
    tokenEndpointResponds(() => HttpResponse.json({ expires_in: 3600 }));

    expect((await failureOf(completeLogin()))?.message).toBe(
      "Storyblok sent an unexpected response when asked to complete the login. Try again in a moment.",
    );
  });

  it("should word a refusal with Storyblok's reason and how to log in again", async () => {
    tokenEndpointResponds(() =>
      HttpResponse.json(
        { error: "invalid_grant", error_description: "The code has expired.\u001b[2J" },
        { status: 400 },
      ),
    );

    expect((await failureOf(completeLogin()))?.message).toBe(
      "Storyblok refused to complete the login (invalid_grant: The code has expired.). Run `storyblok login --oauth --region eu` again.",
    );
  });

  it("should say Storyblok could not be reached when the request fails in transit", async () => {
    tokenEndpointResponds(() => HttpResponse.error());

    const message = (await failureOf(completeLogin()))?.message;
    expect(message).toMatch(/could not reach Storyblok to complete the login/i);
    expect(message).not.toMatch(/HTTP 0/);
  });

  it("should give up on a token request that doesn't answer in time", async () => {
    timesOut();
    tokenEndpointResponds(() => HttpResponse.json({ access_token: "at", expires_in: 900 }));

    expect((await failureOf(completeLogin()))?.message).toMatch(
      /could not reach Storyblok to complete the login/i,
    );
  });

  it("should call a server error temporary", async () => {
    tokenEndpointResponds(() => new HttpResponse("Bad Gateway", { status: 502 }));

    expect((await failureOf(completeLogin()))?.message).toBe(
      "Storyblok could not complete the login (HTTP 502). This is usually temporary, so try again in a moment.",
    );
  });
});

describe("revokeToken", () => {
  const revoke = () => revokeToken("eu", "sb_ort_x");

  it("should report nothing when Storyblok revokes the token", async () => {
    server.use(http.post("https://mapi.storyblok.com/oauth/revoke", () => new HttpResponse(null)));

    expect(await revoke()).toBeUndefined();
  });

  it("should say Storyblok could not be reached when the request fails in transit", async () => {
    server.use(http.post("https://mapi.storyblok.com/oauth/revoke", () => HttpResponse.error()));

    expect(await revoke()).toMatch(/^Storyblok could not be reached/);
  });

  it("should name the status Storyblok answered with", async () => {
    server.use(
      http.post(
        "https://mapi.storyblok.com/oauth/revoke",
        () => new HttpResponse(null, { status: 503 }),
      ),
    );

    expect(await revoke()).toBe("Storyblok answered with HTTP 503");
  });
});
