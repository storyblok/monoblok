import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { getMapiClient } from "../../api";
import {
  downloadFile,
  fetchAllSpaceAssetIds,
  getSharedAsset,
  getSharedAssetFolder,
  transferAsset,
  transferAssets,
} from "./actions";
import { makeGetAssetAPITransport } from "./streams";
import { APIError, isFatalCredentialError } from "../../utils/error/api-error";
import { OAuthLoginEndedError } from "../../lib/oauth/token-provider";
import { resetCredentialContext, setCredentialContext } from "../../utils/error/credential-context";

const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(() => {
  getMapiClient({ personalAccessToken: "valid-token", region: "eu" });
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe("transferAsset", () => {
  it("should convert an asset and return the shared asset", async () => {
    // The backend convert flips ownership only: it sets space_id to null and
    // keeps the original `/f/{space_id}/` filename (it does not rewrite the URL
    // to a `/g/{org_id}/` prefix). space_id: null is the reliable shared marker.
    server.use(
      http.post("https://mapi.storyblok.com/v1/spaces/:spaceId/assets/:assetId/convert", () =>
        HttpResponse.json({
          id: 42,
          space_id: null,
          filename: "https://a.storyblok.com/f/123/500x500/shared.png",
        }),
      ),
    );

    const asset = await transferAsset("123", 42, 7);

    expect(asset.space_id).toBeNull();
  });

  it("should surface a friendly authorization message on 403", async () => {
    server.use(
      http.post("https://mapi.storyblok.com/v1/spaces/:spaceId/assets/:assetId/convert", () =>
        HttpResponse.json({ error: "Forbidden" }, { status: 403 }),
      ),
    );

    const error = await transferAsset("123", 42, 7).catch((e) => e);

    expect(error).toBeInstanceOf(APIError);
    expect(error.message).toContain("write access");
    expect(error.code).toBe(403);
  });
});

describe("fetchAllSpaceAssetIds", () => {
  it("should paginate and return every numeric asset id", async () => {
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/123/assets", ({ request }) => {
        const page = Number(new URL(request.url).searchParams.get("page") ?? 1);
        const pages: Record<number, Array<{ id: number }>> = {
          1: [{ id: 1 }, { id: 2 }],
          2: [{ id: 3 }],
        };
        return HttpResponse.json(
          { assets: pages[page] ?? [] },
          { headers: { Total: "3", "Per-Page": "2" } },
        );
      }),
    );

    const ids = await fetchAllSpaceAssetIds("123");

    expect(ids).toEqual([1, 2, 3]);
  });

  it("should skip entries without a numeric id", async () => {
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/123/assets", () =>
        HttpResponse.json(
          { assets: [{ id: 10 }, { id: null }, { filename: "x.png" }] },
          { headers: { Total: "3", "Per-Page": "100" } },
        ),
      ),
    );

    const ids = await fetchAllSpaceAssetIds("123");

    expect(ids).toEqual([10]);
  });

  it("should forward filter params to the asset list query", async () => {
    let seen: URL | undefined;
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/123/assets", ({ request }) => {
        seen = new URL(request.url);
        return HttpResponse.json(
          { assets: [{ id: 1 }] },
          { headers: { Total: "1", "Per-Page": "100" } },
        );
      }),
    );

    await fetchAllSpaceAssetIds("123", { search: "logo" } as never);

    expect(seen?.searchParams.get("search")).toBe("logo");
  });
});

describe("a space the OAuth login's API cannot find", () => {
  const provideToken = async () => "sb_oat_x";

  beforeEach(() => {
    getMapiClient({ oauthToken: provideToken, region: "eu" });
    setCredentialContext({ kind: "oauth", credential: provideToken, region: "eu" });
    server.use(
      http.get("https://*/v1/spaces/:spaceId/assets", () =>
        HttpResponse.json(["This record could not be found"], { status: 404 }),
      ),
    );
  });
  afterEach(() => resetCredentialContext());

  it("should suggest a token login for a space ID that may belong to China", async () => {
    const error = await fetchAllSpaceAssetIds("123").catch((e) => e);

    expect(error.message).toContain(
      "Space 123 may be in China, which needs a token login. Run `storyblok logout`, then `storyblok login --token <token> --region cn`.",
    );
  });

  it("should not suggest China for a space ID that names its region", async () => {
    const usSpace = "1500000";
    const error = await fetchAllSpaceAssetIds(usSpace).catch((e) => e);

    expect(error.code).toBe(404);
    expect(error.message).not.toContain("China");
  });

  it("should not suggest China for a personal access token", async () => {
    getMapiClient({ personalAccessToken: "valid-token", region: "eu" });
    setCredentialContext({ kind: "pat", credential: "valid-token", region: "eu" });

    const error = await fetchAllSpaceAssetIds("123").catch((e) => e);

    expect(error.code).toBe(404);
    expect(error.message).not.toContain("China");
  });
});

describe("transferAssets", () => {
  it("should report progress once per asset and preserve input order", async () => {
    server.use(
      http.post("https://mapi.storyblok.com/v1/spaces/123/assets/:assetId/convert", ({ params }) =>
        HttpResponse.json({
          id: Number(params.assetId),
          filename: `f-${params.assetId}.png`,
          space_id: null,
        }),
      ),
    );
    const progress: number[] = [];

    const results = await transferAssets("123", [3, 1, 2], 7, {
      onProgress: (completed) => progress.push(completed),
    });

    expect(results.map((r) => r.assetId)).toEqual([3, 1, 2]); // order preserved
    expect(results.every((r) => r.status === "transferred")).toBe(true);
    expect(progress).toHaveLength(3);
    expect(progress[progress.length - 1]).toBe(3);
  });

  it("should capture per-asset failures without aborting the batch", async () => {
    server.use(
      http.post("https://mapi.storyblok.com/v1/spaces/123/assets/:assetId/convert", ({ params }) =>
        Number(params.assetId) === 2
          ? HttpResponse.json({ error: "Forbidden" }, { status: 403 })
          : HttpResponse.json({
              id: Number(params.assetId),
              filename: `f-${params.assetId}.png`,
              space_id: null,
            }),
      ),
    );

    const results = await transferAssets("123", [1, 2, 3], 7);

    expect(results.find((r) => r.assetId === 2)?.status).toBe("failed");
    expect(results.filter((r) => r.status === "transferred")).toHaveLength(2);
  });

  it("should send no transfer still waiting for the rate limit after a permission error", async () => {
    getMapiClient({ personalAccessToken: "valid-token", region: "eu", rateLimit: 2 });
    setCredentialContext({ kind: "pat", credential: "valid-token" });
    const convertRequests: number[] = [];
    server.use(
      http.post(
        "https://mapi.storyblok.com/v1/spaces/123/assets/:assetId/convert",
        ({ params }) => {
          convertRequests.push(Number(params.assetId));
          return HttpResponse.json(
            { error: "Insufficient scope: assets:write is required" },
            { status: 403 },
          );
        },
      ),
    );

    try {
      const results = await transferAssets("123", [1, 2, 3, 4, 5, 6], 7);

      expect(convertRequests.length).toBeLessThan(3);
      expect(results.every((r) => r.status !== "transferred")).toBe(true);
    } finally {
      resetCredentialContext();
    }
  });
});

describe("downloadFile", () => {
  it("should download an http(s) URL", async () => {
    server.use(
      http.get("https://a.storyblok.com/f/123/image.png", () =>
        HttpResponse.arrayBuffer(new Uint8Array([1, 2, 3]).buffer),
      ),
    );

    const buffer = await downloadFile("https://a.storyblok.com/f/123/image.png");

    expect(buffer.byteLength).toBe(3);
  });

  it("should refuse a non-http(s) URL", async () => {
    await expect(downloadFile("file:///etc/passwd")).rejects.toThrow(
      "only http(s) URLs are supported",
    );
  });

  it("should refuse a path that is not a URL", async () => {
    await expect(downloadFile("../../etc/passwd")).rejects.toThrow(
      "only http(s) URLs are supported",
    );
  });
});

describe("single asset lookups with an OAuth login that has ended", () => {
  const LOGIN_ENDED =
    "Your OAuth login is no longer valid. Run `storyblok logout`, then `storyblok login --oauth --region eu` to log in again.";

  beforeEach(() => {
    getMapiClient({
      oauthToken: async () => {
        throw new OAuthLoginEndedError(LOGIN_ENDED);
      },
      region: "eu",
    });
  });

  it.each([
    ["an asset", () => makeGetAssetAPITransport({ spaceId: "123" })(42)],
    ["a library asset", () => getSharedAsset(42, { spaceId: "123" })],
    ["a library folder", () => getSharedAssetFolder(42, { spaceId: "123" })],
  ])("should stop with the remedy when looking up %s", async (_, lookUp) => {
    const error = await lookUp().catch((e) => e);

    expect(error.message).toBe(LOGIN_ENDED);
    expect(isFatalCredentialError(error)).toBe(true);
  });
});
