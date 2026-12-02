import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setupServer } from "msw/node";
import { http, HttpResponse } from "msw";
import { createManagementApiClient } from "../index";

const server = setupServer();

beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const preconditions = {
  canCreateAssetWithSize({ space = "123" }: { space?: string } = {}) {
    let signedBody: { filename?: string; size?: string } | undefined;
    server.use(
      http.post(`https://mapi.storyblok.com/v1/spaces/${space}/assets`, ({ request }) => {
        const query = new URL(request.url).searchParams;
        signedBody = {
          filename: query.get("filename") ?? undefined,
          size: query.get("size") ?? undefined,
        };
        return HttpResponse.json({
          id: 1,
          post_url: "https://s3.amazonaws.com/a.storyblok.com",
          fields: { key: `f/${space}/${signedBody.size}/hash/${signedBody.filename}` },
        });
      }),
      http.post("https://s3.amazonaws.com/a.storyblok.com", () => HttpResponse.json({})),
      http.get(`https://mapi.storyblok.com/v1/spaces/${space}/assets/:asset_id/finish_upload`, () =>
        HttpResponse.json({}),
      ),
      http.get(`https://mapi.storyblok.com/v1/spaces/${space}/assets/:asset_id`, () =>
        HttpResponse.json({
          id: 1,
          filename: `https://a.storyblok.com/f/${space}/2048x1820/hash/hero.png`,
        }),
      ),
    );
    return {
      getSignedBody: () => signedBody,
    };
  },
};

describe("assets.list()", () => {
  it("should successfully retrieve multiple assets", async () => {
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/:space_id/assets", () => {
        return HttpResponse.json({ assets: [] });
      }),
    );
    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });

    const result = await client.assets.list();

    expect(result.error).toBeUndefined();
    expect(Array.isArray(result.data?.assets)).toBe(true);
  });

  it("should return error on 401", async () => {
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/:space_id/assets", () => {
        return HttpResponse.json({ error: "Unauthorized" }, { status: 401 });
      }),
    );
    const client = createManagementApiClient({
      personalAccessToken: "invalid-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });

    const result = await client.assets.list();

    expect(result.error).toBeDefined();
    expect(result.data).toBeUndefined();
    expect(result.response.status).toBe(401);
  });

  it("should allow overriding space_id via path option", async () => {
    let resolvedSpaceId: string | undefined;
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/:space_id/assets", ({ params }) => {
        resolvedSpaceId = String(params.space_id);
        return HttpResponse.json({ assets: [] });
      }),
    );
    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      region: "eu",
      rateLimit: false,
    });

    const result = await client.assets.list({ path: { space_id: 999 } });

    expect(result.error).toBeUndefined();
    expect(resolvedSpaceId).toBe("999");
  });
});

describe("assets.convertToShared()", () => {
  it("should post to the convert endpoint with target_asset_folder_id and return the converted asset", async () => {
    let capturedUrl: string | undefined;
    server.use(
      http.post(
        "https://mapi.storyblok.com/v1/spaces/:space_id/assets/:asset_id/convert",
        ({ request }) => {
          capturedUrl = request.url;
          // The backend convert flips ownership only: space_id becomes null and
          // the original `/f/{space_id}/` filename is kept (no `/g/{org_id}/`
          // rewrite). space_id: null is the reliable shared marker.
          return HttpResponse.json({
            id: 42,
            space_id: null,
            filename: "https://a.storyblok.com/f/123/500x500/shared.png",
          });
        },
      ),
    );
    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });

    const result = await client.assets.convertToShared(42, {
      query: { target_asset_folder_id: 7 },
    });

    expect(result.error).toBeUndefined();
    expect(result.data).toBeDefined();
    expect(result.data?.space_id).toBeNull();
    expect(capturedUrl).toContain("/v1/spaces/123/assets/42/convert");
    expect(capturedUrl).toContain("target_asset_folder_id=7");
  });
});

describe("assets.get()", () => {
  it("should successfully retrieve a single asset", async () => {
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/:space_id/assets/:asset_id", () => {
        return HttpResponse.json({
          asset: { id: 456, filename: "https://a.storyblok.com/f/1/x/hero.png" },
        });
      }),
    );
    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });

    const result = await client.assets.get(456);

    expect(result.error).toBeUndefined();
  });

  it("should return error on 401", async () => {
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/:space_id/assets/:asset_id", () => {
        return HttpResponse.json({ error: "Unauthorized" }, { status: 401 });
      }),
    );
    const client = createManagementApiClient({
      personalAccessToken: "invalid-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });

    const result = await client.assets.get(456);

    expect(result.error).toBeDefined();
    expect(result.data).toBeUndefined();
    expect(result.response.status).toBe(401);
  });
});

const mockSignedResponse = {
  id: "789",
  post_url: "https://s3.example.com/upload",
  fields: {
    key: "assets/123/789/hero.png",
    "Content-Type": "image/png",
    policy: "test-policy",
    "x-amz-credential": "test-credential",
    "x-amz-signature": "test-signature",
  },
};

const mockAsset = {
  id: 789,
  filename: "https://a.storyblok.com/f/123/hero.png",
  space_id: 123,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
  short_filename: "hero.png",
  content_type: "image/png",
  content_length: 1024,
};

describe("assets.upload()", () => {
  it("should create a new asset even when an untyped caller passes an id", async () => {
    let capturedSignQuery: Record<string, string> | undefined;
    server.use(
      http.post("https://mapi.storyblok.com/v1/spaces/:space_id/assets", ({ request }) => {
        capturedSignQuery = Object.fromEntries(new URL(request.url).searchParams);
        return HttpResponse.json(mockSignedResponse);
      }),
      http.post("https://s3.example.com/upload", () => new HttpResponse(null, { status: 204 })),
      http.get(
        "https://mapi.storyblok.com/v1/spaces/:space_id/assets/:asset_id/finish_upload",
        () => HttpResponse.json({ message: "OK" }),
      ),
      http.get("https://mapi.storyblok.com/v1/spaces/:space_id/assets/:asset_id", () =>
        HttpResponse.json(mockAsset),
      ),
    );
    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });
    // Not an object literal, so the type doesn't reject the extra `id`.
    const body = { short_filename: "hero.png", id: 456 };

    await client.assets.upload({ body, file: new Blob(["png"], { type: "image/png" }) });

    expect(capturedSignQuery).toEqual({ filename: "hero.png" });
  });

  it("should perform the full sign -> S3 upload -> finalize -> get flow", async () => {
    const requestLog: string[] = [];
    server.use(
      http.post("https://mapi.storyblok.com/v1/spaces/:space_id/assets", () => {
        requestLog.push("sign");
        return HttpResponse.json(mockSignedResponse);
      }),
      http.post("https://s3.example.com/upload", () => {
        requestLog.push("s3-upload");
        return new HttpResponse(null, { status: 204 });
      }),
      http.get(
        "https://mapi.storyblok.com/v1/spaces/:space_id/assets/:signed_response_object_id/finish_upload",
        () => {
          requestLog.push("finalize");
          return HttpResponse.json({ message: "OK" });
        },
      ),
      http.get("https://mapi.storyblok.com/v1/spaces/:space_id/assets/:asset_id", () => {
        requestLog.push("get");
        return HttpResponse.json(mockAsset);
      }),
    );

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });
    const file = new Blob(["fake-png-data"], { type: "image/png" });

    const result = await client.assets.upload({
      body: { short_filename: "hero.png" },
      file,
    });

    expect(requestLog).toEqual(["sign", "s3-upload", "finalize", "get"]);
    expect(result.id).toBe(789);
    expect(result.short_filename).toBe("hero.png");
    expect(result.filename).toBe("https://a.storyblok.com/f/123/hero.png");
  });

  it("should send the correct sign request query params", async () => {
    let capturedSignQuery: Record<string, string> | undefined;
    server.use(
      http.post("https://mapi.storyblok.com/v1/spaces/:space_id/assets", ({ request }) => {
        capturedSignQuery = Object.fromEntries(new URL(request.url).searchParams);
        return HttpResponse.json(mockSignedResponse);
      }),
      http.post("https://s3.example.com/upload", () => {
        return new HttpResponse(null, { status: 204 });
      }),
      http.get(
        "https://mapi.storyblok.com/v1/spaces/:space_id/assets/:signed_response_object_id/finish_upload",
        () => {
          return HttpResponse.json({ message: "OK" });
        },
      ),
      http.get("https://mapi.storyblok.com/v1/spaces/:space_id/assets/:asset_id", () => {
        return HttpResponse.json(mockAsset);
      }),
    );

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });
    const file = new Blob(["fake-png-data"], { type: "image/png" });

    await client.assets.upload({
      body: { short_filename: "hero.png", asset_folder_id: 42, is_private: true },
      file,
    });

    expect(capturedSignQuery).toEqual({
      filename: "hero.png",
      asset_folder_id: "42",
      is_private: "true",
    });
  });

  it("should include signed fields in the S3 FormData upload", async () => {
    let capturedFormData: FormData | undefined;
    server.use(
      http.post("https://mapi.storyblok.com/v1/spaces/:space_id/assets", () => {
        return HttpResponse.json(mockSignedResponse);
      }),
      http.post("https://s3.example.com/upload", async ({ request }) => {
        capturedFormData = await request.formData();
        return new HttpResponse(null, { status: 204 });
      }),
      http.get(
        "https://mapi.storyblok.com/v1/spaces/:space_id/assets/:signed_response_object_id/finish_upload",
        () => {
          return HttpResponse.json({ message: "OK" });
        },
      ),
      http.get("https://mapi.storyblok.com/v1/spaces/:space_id/assets/:asset_id", () => {
        return HttpResponse.json(mockAsset);
      }),
    );

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });
    const file = new Blob(["fake-png-data"], { type: "image/png" });

    await client.assets.upload({
      body: { short_filename: "hero.png" },
      file,
    });

    expect(capturedFormData).toBeDefined();
    expect(capturedFormData!.get("key")).toBe("assets/123/789/hero.png");
    expect(capturedFormData!.get("Content-Type")).toBe("image/png");
    expect(capturedFormData!.get("policy")).toBe("test-policy");
    const uploadedFile = capturedFormData!.get("file") as File;
    expect(uploadedFile).toBeInstanceOf(File);
    expect(uploadedFile.name).toBe("hero.png");
  });

  it("should call finalize with the correct signed_response_object_id", async () => {
    let capturedFinalizeId: string | undefined;
    server.use(
      http.post("https://mapi.storyblok.com/v1/spaces/:space_id/assets", () => {
        return HttpResponse.json(mockSignedResponse);
      }),
      http.post("https://s3.example.com/upload", () => {
        return new HttpResponse(null, { status: 204 });
      }),
      http.get(
        "https://mapi.storyblok.com/v1/spaces/:space_id/assets/:signed_response_object_id/finish_upload",
        ({ params }) => {
          capturedFinalizeId = String(params.signed_response_object_id);
          return HttpResponse.json({ message: "OK" });
        },
      ),
      http.get("https://mapi.storyblok.com/v1/spaces/:space_id/assets/:asset_id", () => {
        return HttpResponse.json(mockAsset);
      }),
    );

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });
    const file = new Blob(["fake-png-data"], { type: "image/png" });

    await client.assets.upload({
      body: { short_filename: "hero.png" },
      file,
    });

    expect(capturedFinalizeId).toBe("789");
  });

  it("should throw when S3 upload fails", async () => {
    server.use(
      http.post("https://mapi.storyblok.com/v1/spaces/:space_id/assets", () => {
        return HttpResponse.json(mockSignedResponse);
      }),
      http.post("https://s3.example.com/upload", () => {
        return new HttpResponse(null, { status: 403, statusText: "Forbidden" });
      }),
    );

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });
    const file = new Blob(["fake-png-data"], { type: "image/png" });

    await expect(
      client.assets.upload({ body: { short_filename: "hero.png" }, file }),
    ).rejects.toThrow("Failed to upload asset to S3");
  });

  it("should throw when sign response has no id", async () => {
    server.use(
      http.post("https://mapi.storyblok.com/v1/spaces/:space_id/assets", () => {
        return HttpResponse.json({ post_url: "https://s3.example.com/upload", fields: {} });
      }),
    );

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });
    const file = new Blob(["fake-png-data"], { type: "image/png" });

    await expect(
      client.assets.upload({ body: { short_filename: "hero.png" }, file }),
    ).rejects.toThrow("Invalid signed response: missing id");
  });
});

describe("assets.create()", () => {
  it("forwards the `size` field to the sign request so the CDN URL keeps its dimensions", async () => {
    const { getSignedBody } = preconditions.canCreateAssetWithSize();
    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });

    await client.assets.create({
      body: { short_filename: "hero.png", size: "2048x1820" },
      file: new ArrayBuffer(0),
    });

    expect(getSignedBody()?.size).toBe("2048x1820");
  });

  it("should upload and return asset when no metadata is provided", async () => {
    const requestLog: string[] = [];
    server.use(
      http.post("https://mapi.storyblok.com/v1/spaces/:space_id/assets", () => {
        requestLog.push("sign");
        return HttpResponse.json(mockSignedResponse);
      }),
      http.post("https://s3.example.com/upload", () => {
        requestLog.push("s3-upload");
        return new HttpResponse(null, { status: 204 });
      }),
      http.get(
        "https://mapi.storyblok.com/v1/spaces/:space_id/assets/:signed_response_object_id/finish_upload",
        () => {
          requestLog.push("finalize");
          return HttpResponse.json({ message: "OK" });
        },
      ),
      http.get("https://mapi.storyblok.com/v1/spaces/:space_id/assets/:asset_id", () => {
        requestLog.push("get");
        return HttpResponse.json(mockAsset);
      }),
    );

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });
    const file = new Blob(["fake-png-data"], { type: "image/png" });

    const result = await client.assets.create({
      body: { short_filename: "hero.png" },
      file,
    });

    expect(requestLog).toEqual(["sign", "s3-upload", "finalize", "get"]);
    expect(result.id).toBe(789);
  });

  it("should upload then update metadata when metadata fields are provided", async () => {
    const requestLog: string[] = [];
    let capturedUpdateBody: Record<string, unknown> | undefined;

    const updatedAsset = { ...mockAsset, alt: "A hero image", title: "Hero" };

    server.use(
      http.post("https://mapi.storyblok.com/v1/spaces/:space_id/assets", ({ request }) => {
        if (request.method === "POST") {
          requestLog.push("sign");
        }
        return HttpResponse.json(mockSignedResponse);
      }),
      http.post("https://s3.example.com/upload", () => {
        requestLog.push("s3-upload");
        return new HttpResponse(null, { status: 204 });
      }),
      http.get(
        "https://mapi.storyblok.com/v1/spaces/:space_id/assets/:signed_response_object_id/finish_upload",
        () => {
          requestLog.push("finalize");
          return HttpResponse.json({ message: "OK" });
        },
      ),
      http.patch(
        "https://mapi.storyblok.com/v1/spaces/:space_id/assets/:asset_id",
        async ({ request }) => {
          requestLog.push("update");
          capturedUpdateBody = (await request.json()) as Record<string, unknown>;
          return new HttpResponse(null, { status: 204 });
        },
      ),
      http.get("https://mapi.storyblok.com/v1/spaces/:space_id/assets/:asset_id", () => {
        requestLog.push("get");
        return HttpResponse.json(updatedAsset);
      }),
    );

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });
    const file = new Blob(["fake-png-data"], { type: "image/png" });

    const result = await client.assets.create({
      body: { short_filename: "hero.png", alt: "A hero image", title: "Hero" },
      file,
    });

    expect(requestLog).toEqual(["sign", "s3-upload", "finalize", "get", "update", "get"]);
    expect(capturedUpdateBody).toEqual({ asset: { alt: "A hero image", title: "Hero" } });
    expect(result.alt).toBe("A hero image");
    expect(result.title).toBe("Hero");
  });

  it("should pass upload-only fields to sign and exclude them from metadata update", async () => {
    let capturedSignQuery: Record<string, string> | undefined;
    let capturedUpdateBody: Record<string, unknown> | undefined;

    server.use(
      http.post("https://mapi.storyblok.com/v1/spaces/:space_id/assets", ({ request }) => {
        capturedSignQuery = Object.fromEntries(new URL(request.url).searchParams);
        return HttpResponse.json(mockSignedResponse);
      }),
      http.post("https://s3.example.com/upload", () => {
        return new HttpResponse(null, { status: 204 });
      }),
      http.get(
        "https://mapi.storyblok.com/v1/spaces/:space_id/assets/:signed_response_object_id/finish_upload",
        () => {
          return HttpResponse.json({ message: "OK" });
        },
      ),
      http.patch(
        "https://mapi.storyblok.com/v1/spaces/:space_id/assets/:asset_id",
        async ({ request }) => {
          capturedUpdateBody = (await request.json()) as Record<string, unknown>;
          return new HttpResponse(null, { status: 204 });
        },
      ),
      http.get("https://mapi.storyblok.com/v1/spaces/:space_id/assets/:asset_id", () => {
        return HttpResponse.json(mockAsset);
      }),
    );

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });
    const file = new Blob(["fake-png-data"], { type: "image/png" });

    await client.assets.create({
      body: {
        short_filename: "hero.png",
        asset_folder_id: 42,
        is_private: true,
        alt: "Hero image",
      },
      file,
    });

    expect(capturedSignQuery).toEqual({
      filename: "hero.png",
      asset_folder_id: "42",
      is_private: "true",
    });
    expect(capturedUpdateBody).toEqual({ asset: { alt: "Hero image" } });
  });
});

describe("assets.update() with file replacement", () => {
  const assetGetRequests: string[] = [];
  const servesCurrentAsset = ({ isPrivate = false }: { isPrivate?: boolean } = {}) => {
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/:space_id/assets/:asset_id", ({ params }) => {
        assetGetRequests.push(String(params.asset_id));
        return HttpResponse.json({ ...mockAsset, is_private: isPrivate });
      }),
    );
  };
  beforeEach(() => {
    assetGetRequests.length = 0;
    servesCurrentAsset();
  });

  it("should perform sign -> S3 upload -> finalize for file replacement", async () => {
    const requestLog: string[] = [];
    let capturedSignQuery: Record<string, string> | undefined;

    server.use(
      http.post("https://mapi.storyblok.com/v1/spaces/:space_id/assets", ({ request }) => {
        requestLog.push("sign");
        capturedSignQuery = Object.fromEntries(new URL(request.url).searchParams);
        return HttpResponse.json(mockSignedResponse);
      }),
      http.post("https://s3.example.com/upload", () => {
        requestLog.push("s3-upload");
        return new HttpResponse(null, { status: 204 });
      }),
      http.get(
        "https://mapi.storyblok.com/v1/spaces/:space_id/assets/:signed_response_object_id/finish_upload",
        () => {
          requestLog.push("finalize");
          return HttpResponse.json({ message: "OK" });
        },
      ),
    );

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });
    const file = new Blob(["new-png-data"], { type: "image/png" });

    await client.assets.update(789, {
      body: { short_filename: "hero-v2.png", asset: {} },
      file,
    });

    expect(requestLog).toEqual(["sign", "s3-upload", "finalize"]);
    expect(capturedSignQuery).toEqual({ filename: "hero-v2.png", id: "789", is_private: "false" });
  });

  it("should replace the file of the existing asset instead of creating a new asset", async () => {
    const EXISTING_ASSET_ID = 789;
    const NEW_ASSET_ID = 1001;
    const assetIdsInSpace = new Set([EXISTING_ASSET_ID]);
    const finishedAssetIds: number[] = [];
    const updatedAssetIds: number[] = [];

    server.use(
      // Like the API: signing with `id` re-signs that asset, signing without it starts a new one.
      http.post("https://mapi.storyblok.com/v1/spaces/:space_id/assets", ({ request }) => {
        const requestedId = new URL(request.url).searchParams.get("id");
        const id = requestedId ? Number(requestedId) : NEW_ASSET_ID;
        assetIdsInSpace.add(id);
        return HttpResponse.json({ ...mockSignedResponse, id });
      }),
      http.post("https://s3.example.com/upload", () => new HttpResponse(null, { status: 204 })),
      http.get(
        "https://mapi.storyblok.com/v1/spaces/:space_id/assets/:asset_id/finish_upload",
        ({ params }) => {
          finishedAssetIds.push(Number(params.asset_id));
          return HttpResponse.json({ message: "OK" });
        },
      ),
      http.patch(
        "https://mapi.storyblok.com/v1/spaces/:space_id/assets/:asset_id",
        ({ params }) => {
          updatedAssetIds.push(Number(params.asset_id));
          return new HttpResponse(null, { status: 204 });
        },
      ),
    );

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });
    const file = new Blob(["new-png-data"], { type: "image/png" });

    await client.assets.update(EXISTING_ASSET_ID, {
      body: { short_filename: "hero.png", asset: { alt: "Hero" } },
      file,
    });

    expect([...assetIdsInSpace]).toEqual([EXISTING_ASSET_ID]);
    expect(finishedAssetIds).toEqual([EXISTING_ASSET_ID]);
    expect(updatedAssetIds).toEqual([EXISTING_ASSET_ID]);
  });

  it("should replace file and update metadata when both are provided", async () => {
    const requestLog: string[] = [];
    let capturedUpdateBody: Record<string, unknown> | undefined;

    server.use(
      http.post("https://mapi.storyblok.com/v1/spaces/:space_id/assets", () => {
        requestLog.push("sign");
        return HttpResponse.json(mockSignedResponse);
      }),
      http.post("https://s3.example.com/upload", () => {
        requestLog.push("s3-upload");
        return new HttpResponse(null, { status: 204 });
      }),
      http.get(
        "https://mapi.storyblok.com/v1/spaces/:space_id/assets/:signed_response_object_id/finish_upload",
        () => {
          requestLog.push("finalize");
          return HttpResponse.json({ message: "OK" });
        },
      ),
      http.patch(
        "https://mapi.storyblok.com/v1/spaces/:space_id/assets/:asset_id",
        async ({ request }) => {
          requestLog.push("update");
          capturedUpdateBody = (await request.json()) as Record<string, unknown>;
          return new HttpResponse(null, { status: 204 });
        },
      ),
    );

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });
    const file = new Blob(["new-png-data"], { type: "image/png" });

    await client.assets.update(789, {
      body: {
        short_filename: "hero-v2.png",
        asset: { alt: "Updated hero", title: "Hero V2" },
      },
      file,
    });

    expect(requestLog).toEqual(["update", "sign", "s3-upload", "finalize"]);
    expect(capturedUpdateBody).toEqual({
      asset: { alt: "Updated hero", title: "Hero V2" },
    });
  });

  it("should skip metadata update when asset body is empty", async () => {
    const requestLog: string[] = [];

    server.use(
      http.post("https://mapi.storyblok.com/v1/spaces/:space_id/assets", () => {
        requestLog.push("sign");
        return HttpResponse.json(mockSignedResponse);
      }),
      http.post("https://s3.example.com/upload", () => {
        requestLog.push("s3-upload");
        return new HttpResponse(null, { status: 204 });
      }),
      http.get(
        "https://mapi.storyblok.com/v1/spaces/:space_id/assets/:signed_response_object_id/finish_upload",
        () => {
          requestLog.push("finalize");
          return HttpResponse.json({ message: "OK" });
        },
      ),
      http.patch("https://mapi.storyblok.com/v1/spaces/:space_id/assets/:asset_id", () => {
        requestLog.push("update");
        return new HttpResponse(null, { status: 204 });
      }),
    );

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });
    const file = new Blob(["new-png-data"], { type: "image/png" });

    await client.assets.update(789, {
      body: { short_filename: "hero-v2.png", asset: {} },
      file,
    });

    expect(requestLog).toEqual(["sign", "s3-upload", "finalize"]);
    expect(requestLog).not.toContain("update");
  });

  it("should keep the file of a private asset private when replacing it", async () => {
    servesCurrentAsset({ isPrivate: true });
    let capturedSignQuery: Record<string, string> | undefined;
    server.use(
      http.post("https://mapi.storyblok.com/v1/spaces/:space_id/assets", ({ request }) => {
        capturedSignQuery = Object.fromEntries(new URL(request.url).searchParams);
        return HttpResponse.json(mockSignedResponse);
      }),
      http.post("https://s3.example.com/upload", () => new HttpResponse(null, { status: 204 })),
      http.get(
        "https://mapi.storyblok.com/v1/spaces/:space_id/assets/:asset_id/finish_upload",
        () => HttpResponse.json({ message: "OK" }),
      ),
    );
    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });

    await client.assets.update(789, {
      body: { short_filename: "hero.png", asset: {} },
      file: new Blob(["new-png-data"], { type: "image/png" }),
    });

    expect(capturedSignQuery?.is_private).toBe("true");
  });

  it("should sign with the privacy from the update body instead of looking it up", async () => {
    let capturedSignQuery: Record<string, string> | undefined;
    server.use(
      http.patch(
        "https://mapi.storyblok.com/v1/spaces/:space_id/assets/:asset_id",
        () => new HttpResponse(null, { status: 204 }),
      ),
      http.post("https://mapi.storyblok.com/v1/spaces/:space_id/assets", ({ request }) => {
        capturedSignQuery = Object.fromEntries(new URL(request.url).searchParams);
        return HttpResponse.json(mockSignedResponse);
      }),
      http.post("https://s3.example.com/upload", () => new HttpResponse(null, { status: 204 })),
      http.get(
        "https://mapi.storyblok.com/v1/spaces/:space_id/assets/:asset_id/finish_upload",
        () => HttpResponse.json({ message: "OK" }),
      ),
    );
    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });

    await client.assets.update(789, {
      body: { short_filename: "hero.png", asset: { is_private: true } },
      file: new Blob(["new-png-data"], { type: "image/png" }),
    });

    expect(capturedSignQuery?.is_private).toBe("true");
    expect(assetGetRequests).toEqual([]);
  });

  it("should leave the file untouched when the metadata update is rejected", async () => {
    let signed = false;
    server.use(
      http.patch("https://mapi.storyblok.com/v1/spaces/:space_id/assets/:asset_id", () =>
        HttpResponse.json({ asset_folder_id: ["is invalid"] }, { status: 422 }),
      ),
      http.post("https://mapi.storyblok.com/v1/spaces/:space_id/assets", () => {
        signed = true;
        return HttpResponse.json(mockSignedResponse);
      }),
    );
    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });

    await expect(
      client.assets.update(789, {
        body: { short_filename: "hero.png", asset: { asset_folder_id: 999 } },
        file: new Blob(["new-png-data"], { type: "image/png" }),
      }),
    ).rejects.toThrow();
    expect(signed).toBe(false);
  });

  it("should fail without uploading when the API signs a different asset than the one being replaced", async () => {
    let uploaded = false;
    server.use(
      http.post("https://mapi.storyblok.com/v1/spaces/:space_id/assets", () =>
        HttpResponse.json({ ...mockSignedResponse, id: "1001" }),
      ),
      http.post("https://s3.example.com/upload", () => {
        uploaded = true;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });

    await expect(
      client.assets.update(789, {
        body: { short_filename: "hero.png", asset: {} },
        file: new Blob(["new-png-data"], { type: "image/png" }),
      }),
    ).rejects.toThrow("signed asset 1001");
    expect(uploaded).toBe(false);
  });

  const replacementFile = () => new Blob(["new-png-data"], { type: "image/png" });
  const testClient = () =>
    createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });

  it.each([
    ["an empty short_filename", "", replacementFile],
    ["an empty file", "hero.png", () => new Blob([], { type: "image/png" })],
  ])("should change nothing when replacing with %s", async (_, shortFilename, file) => {
    const requests: string[] = [];
    server.use(
      http.patch("https://mapi.storyblok.com/v1/spaces/:space_id/assets/:asset_id", () => {
        requests.push("update");
        return new HttpResponse(null, { status: 204 });
      }),
      http.post("https://mapi.storyblok.com/v1/spaces/:space_id/assets", () => {
        requests.push("sign");
        return HttpResponse.json(mockSignedResponse);
      }),
    );

    await expect(
      testClient().assets.update(789, {
        body: { short_filename: shortFilename, asset: { alt: "Hero" } },
        file: file(),
      }),
    ).rejects.toThrow();
    expect(requests).toEqual([]);
  });

  it("should send null fields to clear them when replacing the file", async () => {
    let capturedUpdateBody: unknown;
    server.use(
      http.patch(
        "https://mapi.storyblok.com/v1/spaces/:space_id/assets/:asset_id",
        async ({ request }) => {
          capturedUpdateBody = await request.json();
          return new HttpResponse(null, { status: 204 });
        },
      ),
      http.post("https://mapi.storyblok.com/v1/spaces/:space_id/assets", () =>
        HttpResponse.json(mockSignedResponse),
      ),
      http.post("https://s3.example.com/upload", () => new HttpResponse(null, { status: 204 })),
      http.get(
        "https://mapi.storyblok.com/v1/spaces/:space_id/assets/:asset_id/finish_upload",
        () => HttpResponse.json({ message: "OK" }),
      ),
    );

    await testClient().assets.update(789, {
      body: { short_filename: "hero.png", asset: { alt: null } },
      file: replacementFile(),
    });

    expect(capturedUpdateBody).toEqual({ asset: { alt: null } });
  });

  it("should keep the metadata update when the upload fails afterwards", async () => {
    const requests: string[] = [];
    server.use(
      http.patch("https://mapi.storyblok.com/v1/spaces/:space_id/assets/:asset_id", () => {
        requests.push("update");
        return new HttpResponse(null, { status: 204 });
      }),
      http.post("https://mapi.storyblok.com/v1/spaces/:space_id/assets", () => {
        requests.push("sign");
        return HttpResponse.json(mockSignedResponse);
      }),
      http.post(
        "https://s3.example.com/upload",
        () => new HttpResponse(null, { status: 400, statusText: "EntityTooSmall" }),
      ),
    );

    await expect(
      testClient().assets.update(789, {
        body: { short_filename: "hero.png", asset: { alt: "Hero" } },
        file: replacementFile(),
      }),
    ).rejects.toThrow("Failed to upload asset to S3");
    expect(requests).toEqual(["update", "sign"]);
  });

  it("should not upload when looking up the asset's privacy fails", async () => {
    let signed = false;
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/:space_id/assets/:asset_id", () =>
        HttpResponse.json({ error: "Internal Server Error" }, { status: 500 }),
      ),
      http.post("https://mapi.storyblok.com/v1/spaces/:space_id/assets", () => {
        signed = true;
        return HttpResponse.json(mockSignedResponse);
      }),
    );

    await expect(
      testClient().assets.update(789, {
        body: { short_filename: "hero.png", asset: {} },
        file: replacementFile(),
      }),
    ).rejects.toThrow();
    expect(signed).toBe(false);
  });

  it("should replace the file when a plain-JS caller passes the id as a string", async () => {
    const finishedAssetIds: string[] = [];
    server.use(
      http.post("https://mapi.storyblok.com/v1/spaces/:space_id/assets", () =>
        HttpResponse.json(mockSignedResponse),
      ),
      http.post("https://s3.example.com/upload", () => new HttpResponse(null, { status: 204 })),
      http.get(
        "https://mapi.storyblok.com/v1/spaces/:space_id/assets/:asset_id/finish_upload",
        ({ params }) => {
          finishedAssetIds.push(String(params.asset_id));
          return HttpResponse.json({ message: "OK" });
        },
      ),
    );

    // @ts-expect-error -- untyped callers can pass the id from parsed JSON as a string.
    await testClient().assets.update("789", {
      body: { short_filename: "hero.png", asset: {} },
      file: replacementFile(),
    });

    expect(finishedAssetIds).toEqual(["789"]);
  });

  it("should keep the signed upload policy out of the error when the API signs another asset", async () => {
    server.use(
      http.post("https://mapi.storyblok.com/v1/spaces/:space_id/assets", () =>
        HttpResponse.json({ ...mockSignedResponse, id: "1001" }),
      ),
    );

    const error = await testClient()
      .assets.update(789, {
        body: { short_filename: "hero.png", asset: {} },
        file: replacementFile(),
      })
      .catch((caught: unknown) => caught);

    expect(JSON.stringify(error)).not.toContain("test-policy");
    expect(JSON.stringify(error)).not.toContain("test-signature");
  });

  it("should throw when S3 upload fails during file replacement", async () => {
    server.use(
      http.post("https://mapi.storyblok.com/v1/spaces/:space_id/assets", () => {
        return HttpResponse.json(mockSignedResponse);
      }),
      http.post("https://s3.example.com/upload", () => {
        return new HttpResponse(null, { status: 403, statusText: "Forbidden" });
      }),
    );

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });
    const file = new Blob(["new-png-data"], { type: "image/png" });

    await expect(
      client.assets.update(789, {
        body: { short_filename: "hero-v2.png", asset: {} },
        file,
      }),
    ).rejects.toThrow("Failed to upload asset to S3");
  });
});
