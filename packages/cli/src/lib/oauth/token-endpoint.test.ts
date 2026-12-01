import { exchangeToken, revokeToken } from "./token-endpoint";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

const handlers = [
  http.post("https://mapi.storyblok.com/oauth/token", async () => {
    return HttpResponse.json({
      access_token: "access-token-value",
      refresh_token: "refresh-token-value",
      expires_in: 3600,
      scope: "read write",
    });
  }),
];

const server = setupServer(...handlers);

const failureOf = (promise: Promise<unknown>): Promise<Error | undefined> =>
  promise.then(
    () => undefined,
    (failure: Error) => failure,
  );

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));

afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe("exchangeToken", () => {
  it("should resolve with the access token and expires_in on a valid response", async () => {
    const result = await exchangeToken("eu", { grant_type: "authorization_code", code: "abc" });
    expect(result.access_token).toBe("access-token-value");
    expect(typeof result.expires_in).toBe("number");
    expect(result.expires_in).toBe(3600);
  });

  it("should reject with a CommandError when the response is missing access_token", async () => {
    server.use(
      http.post("https://mapi.storyblok.com/oauth/token", async () => {
        return HttpResponse.json({
          expires_in: 3600,
        });
      }),
    );

    await expect(
      exchangeToken("eu", { grant_type: "authorization_code", code: "abc" }),
    ).rejects.toThrow(/without the expected tokens/);
  });

  it("should reject with a CommandError including the error code on an error status", async () => {
    server.use(
      http.post("https://mapi.storyblok.com/oauth/token", async () => {
        return HttpResponse.json({ error: "invalid_grant" }, { status: 400 });
      }),
    );

    await expect(
      exchangeToken("eu", { grant_type: "authorization_code", code: "abc" }),
    ).rejects.toThrow(/invalid_grant/);
  });

  it("should say Storyblok could not be reached when the request fails in transit", async () => {
    server.use(http.post("https://mapi.storyblok.com/oauth/token", () => HttpResponse.error()));

    const error = await failureOf(
      exchangeToken("eu", { grant_type: "authorization_code", code: "abc" }),
    );
    expect(error?.message).toMatch(/could not reach Storyblok/i);
    expect(error?.message).not.toMatch(/HTTP 0|\(0\)/);
  });

  it("should call a server error temporary rather than a rejection", async () => {
    server.use(
      http.post(
        "https://mapi.storyblok.com/oauth/token",
        () => new HttpResponse("Bad Gateway", { status: 502 }),
      ),
    );

    const error = await failureOf(
      exchangeToken("eu", { grant_type: "refresh_token", code: "abc" }),
    );
    expect(error?.message).toMatch(/temporar/);
    expect(error?.message).not.toMatch(/reject|refuse/i);
  });

  it("should word a rejection without dumping the raw response", async () => {
    server.use(
      http.post("https://mapi.storyblok.com/oauth/token", () =>
        HttpResponse.json(
          { error: "invalid_grant", error_description: "The code has expired." },
          { status: 400 },
        ),
      ),
    );

    const error = await failureOf(
      exchangeToken("eu", { grant_type: "authorization_code", code: "abc" }),
    );
    expect(error?.message).toMatch(/refused .*invalid_grant: The code has expired\./);
    expect(error?.message).toContain("storyblok login --oauth --region eu");
    expect(error?.message).not.toContain("{");
  });
});

describe("revokeToken", () => {
  const client = { client_id: "id", client_secret: "secret" };
  const revoke = () => failureOf(revokeToken("eu", "sb_ort_x", client));

  it("should say Storyblok could not be reached when the request fails in transit", async () => {
    server.use(http.post("https://mapi.storyblok.com/oauth/revoke", () => HttpResponse.error()));

    expect((await revoke())?.message).toMatch(/could not reach Storyblok/i);
  });

  it("should call a server error temporary rather than a rejection", async () => {
    server.use(
      http.post(
        "https://mapi.storyblok.com/oauth/revoke",
        () => new HttpResponse(null, { status: 503 }),
      ),
    );

    const message = (await revoke())?.message;
    expect(message).toMatch(/temporar/);
    expect(message).not.toMatch(/endpoint/i);
  });
});
