import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { introspectGrant } from "./grant";

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

describe("introspectGrant", () => {
  it("should give up on a grant request that doesn't answer in time", async () => {
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(
      AbortSignal.abort(new DOMException("The operation timed out.", "TimeoutError")),
    );
    server.use(
      http.get("https://mapi.storyblok.com/v1/oauth/grant", () =>
        HttpResponse.json({ grant: { scopes: [], spaces: [{ id: 1, region: "eu" }] } }),
      ),
    );

    await expect(introspectGrant("eu", "sb_oat_token")).rejects.toThrow(
      /could not reach Storyblok/i,
    );
  });

  // The API nests the payload under a `grant` root key.
  it("should unwrap the `grant` root and return scopes and granted spaces", async () => {
    server.use(
      http.get("https://mapi.storyblok.com/v1/oauth/grant", () =>
        HttpResponse.json({
          grant: {
            scopes: ["stories:read", "offline_access"],
            spaces: [{ id: 123, region: "eu" }],
          },
        }),
      ),
    );

    expect(await introspectGrant("eu", "sb_oat_token")).toEqual({
      scopes: ["stories:read", "offline_access"],
      spaces: [{ id: 123, region: "eu" }],
    });
  });

  it.each([
    ["no grant", {}],
    ["a grant without spaces", { grant: { scopes: ["stories:read"] } }],
    [
      "a space without a numeric id",
      { grant: { scopes: [], spaces: [{ id: "1\u001b[2J", region: "eu" }] } },
    ],
  ])("should reject a response with %s rather than read it as unrestricted", async (_, body) => {
    server.use(
      http.get("https://mapi.storyblok.com/v1/oauth/grant", () => HttpResponse.json(body)),
    );

    await expect(introspectGrant("eu", "sb_oat_token")).rejects.toThrow(
      "did not say which spaces the login covers",
    );
  });

  it("should accept an empty spaces list as an unrestricted grant", async () => {
    server.use(
      http.get("https://mapi.storyblok.com/v1/oauth/grant", () =>
        HttpResponse.json({ grant: { scopes: [], spaces: [] } }),
      ),
    );

    expect((await introspectGrant("eu", "sb_oat_token")).spaces).toEqual([]);
  });

  it("should tell the user to log in again when Storyblok refuses the request", async () => {
    server.use(
      http.get("https://mapi.storyblok.com/v1/oauth/grant", () =>
        HttpResponse.json({ error: "Unauthorized" }, { status: 401 }),
      ),
    );
    await expect(introspectGrant("eu", "bad")).rejects.toThrow(
      /refused .*Run `storyblok login --oauth --region eu` again/,
    );
  });

  it("should call a server error temporary rather than a refusal", async () => {
    server.use(
      http.get(
        "https://mapi.storyblok.com/v1/oauth/grant",
        () => new HttpResponse("Bad Gateway", { status: 502 }),
      ),
    );
    await expect(introspectGrant("eu", "sb_oat_token")).rejects.toThrow(/temporar/);
  });

  it("should say Storyblok could not be reached when the request fails in transit", async () => {
    server.use(http.get("https://mapi.storyblok.com/v1/oauth/grant", () => HttpResponse.error()));
    await expect(introspectGrant("eu", "sb_oat_token")).rejects.toThrow(
      /could not reach Storyblok/i,
    );
  });
});
