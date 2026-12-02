import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createManagementApiClient, type SharedAssetUploadRequest } from "../index";

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const client = createManagementApiClient({
  personalAccessToken: "test-token",
  spaceId: 12345,
  region: "eu",
  rateLimit: false,
});

describe("sharedAssets resource", () => {
  it("lists shared assets for a library", async () => {
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/12345/shared_assets", ({ request }) => {
        expect(new URL(request.url).searchParams.get("in_folder")).toBe("7");
        return HttpResponse.json(
          {
            assets: [
              { id: 1, filename: "https://a.storyblok.com/f/12345/x.png", asset_folder_id: 7 },
            ],
          },
          { headers: { Total: "1", "Per-Page": "100" } },
        );
      }),
    );

    const { data } = await client.sharedAssets.list({ query: { in_folder: 7 } });

    expect(data?.assets?.[0]?.id).toBe(1);
  });

  it("creates a shared asset via sign -> S3 -> finish flow", async () => {
    server.use(
      http.post("https://mapi.storyblok.com/v1/spaces/12345/shared_assets", () =>
        HttpResponse.json({
          id: 55,
          post_url: "https://s3.test/upload",
          fields: { key: "g/1/x.png", "Content-Type": "image/png" },
        }),
      ),
      http.post("https://s3.test/upload", () => new HttpResponse(null, { status: 204 })),
      http.get("https://mapi.storyblok.com/v1/spaces/12345/shared_assets/55/finish_upload", () =>
        HttpResponse.json({ id: 55, filename: "https://a.storyblok.com/g/1/x.png" }),
      ),
      http.get("https://mapi.storyblok.com/v1/spaces/12345/shared_assets/55", () =>
        HttpResponse.json({
          id: 55,
          filename: "https://a.storyblok.com/g/1/x.png",
          asset_folder_id: 7,
        }),
      ),
    );

    const asset = await client.sharedAssets.create({
      body: { short_filename: "x.png", asset_folder_id: 7 },
      file: new ArrayBuffer(4),
    });

    expect(asset.id).toBe(55);
  });

  it("should create a new shared asset even when an untyped caller passes an id", async () => {
    const signRequests: URL[] = [];
    server.use(
      http.post("https://mapi.storyblok.com/v1/spaces/12345/shared_assets", ({ request }) => {
        signRequests.push(new URL(request.url));
        return HttpResponse.json({
          id: 55,
          post_url: "https://s3.test/upload",
          fields: { key: "g/1/x.png", "Content-Type": "image/png" },
        });
      }),
      http.post("https://s3.test/upload", () => new HttpResponse(null, { status: 204 })),
      http.get("https://mapi.storyblok.com/v1/spaces/12345/shared_assets/55/finish_upload", () =>
        HttpResponse.json({ id: 55 }),
      ),
      http.get("https://mapi.storyblok.com/v1/spaces/12345/shared_assets/55", () =>
        HttpResponse.json({ id: 55 }),
      ),
    );
    // Not an object literal, so the type doesn't reject the extra `id`.
    const body = { short_filename: "x.png", asset_folder_id: 7, id: 77 };

    await client.sharedAssets.upload({ body, file: new ArrayBuffer(4) });

    expect(signRequests[0]?.searchParams.has("id")).toBe(false);
  });

  // Regression guard: replacing a shared asset's file re-signs the *existing*
  // asset by passing an undocumented `id` query param (and no
  // `asset_folder_id`). Neither is in the OpenAPI spec, so the generated types
  // cannot enforce it — dropping `id` would silently create a duplicate asset
  // instead of replacing the file.
  it("should re-sign an existing shared asset when replacing its file", async () => {
    const signRequests: URL[] = [];
    const updatedIds: string[] = [];
    server.use(
      http.post("https://mapi.storyblok.com/v1/spaces/12345/shared_assets", ({ request }) => {
        signRequests.push(new URL(request.url));
        return HttpResponse.json({
          id: 77,
          post_url: "https://s3.test/upload",
          fields: { key: "g/1/y.png", "Content-Type": "image/png" },
        });
      }),
      http.post("https://s3.test/upload", () => new HttpResponse(null, { status: 204 })),
      http.get("https://mapi.storyblok.com/v1/spaces/12345/shared_assets/77/finish_upload", () =>
        HttpResponse.json({ id: 77, filename: "https://a.storyblok.com/g/1/y.png" }),
      ),
      http.put(
        "https://mapi.storyblok.com/v1/spaces/12345/shared_assets/:assetId",
        ({ params }) => {
          updatedIds.push(String(params.assetId));
          return new HttpResponse(null, { status: 204 });
        },
      ),
      http.get("https://mapi.storyblok.com/v1/spaces/12345/shared_assets/77", () =>
        HttpResponse.json({ id: 77, is_private: false }),
      ),
    );

    await client.sharedAssets.update(77, {
      body: { asset: { title: "New title" }, short_filename: "y.png" },
      file: new ArrayBuffer(4),
    });

    expect(signRequests).toHaveLength(1);
    expect(signRequests[0]?.searchParams.get("id")).toBe("77");
    expect(signRequests[0]?.searchParams.get("filename")).toBe("y.png");
    expect(signRequests[0]?.searchParams.has("asset_folder_id")).toBe(false);
    expect(signRequests[0]?.searchParams.get("is_private")).toBe("false");
    expect(updatedIds).toEqual(["77"]);
  });

  it("should keep the file of a private shared asset private when replacing it", async () => {
    const signRequests: URL[] = [];
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/12345/shared_assets/77", () =>
        HttpResponse.json({ id: 77, is_private: true }),
      ),
      http.post("https://mapi.storyblok.com/v1/spaces/12345/shared_assets", ({ request }) => {
        signRequests.push(new URL(request.url));
        return HttpResponse.json({
          id: 77,
          post_url: "https://s3.test/upload",
          fields: { key: "g/1/y.png", "Content-Type": "image/png" },
        });
      }),
      http.post("https://s3.test/upload", () => new HttpResponse(null, { status: 204 })),
      http.get("https://mapi.storyblok.com/v1/spaces/12345/shared_assets/77/finish_upload", () =>
        HttpResponse.json({ id: 77 }),
      ),
    );

    await client.sharedAssets.update(77, {
      body: { asset: {}, short_filename: "y.png" },
      file: new ArrayBuffer(4),
    });

    expect(signRequests[0]?.searchParams.get("is_private")).toBe("true");
  });

  it("should leave the file untouched when the metadata update is rejected", async () => {
    let signed = false;
    server.use(
      http.put("https://mapi.storyblok.com/v1/spaces/12345/shared_assets/77", () =>
        HttpResponse.json({ asset_folder_id: ["is invalid"] }, { status: 422 }),
      ),
      http.post("https://mapi.storyblok.com/v1/spaces/12345/shared_assets", () => {
        signed = true;
        return HttpResponse.json({ id: 77 });
      }),
    );

    await expect(
      client.sharedAssets.update(77, {
        body: { asset: { asset_folder_id: 999 }, short_filename: "y.png" },
        file: new ArrayBuffer(4),
      }),
    ).rejects.toThrow();
    expect(signed).toBe(false);
  });

  const replacesFileOf77 = (signRequests: URL[], updateRequests: string[]) =>
    server.use(
      http.put(
        "https://mapi.storyblok.com/v1/spaces/12345/shared_assets/77",
        async ({ request }) => {
          updateRequests.push(await request.text());
          return new HttpResponse(null, { status: 204 });
        },
      ),
      http.post("https://mapi.storyblok.com/v1/spaces/12345/shared_assets", ({ request }) => {
        signRequests.push(new URL(request.url));
        return HttpResponse.json({
          id: 77,
          post_url: "https://s3.test/upload",
          fields: { key: "g/1/y.png", "Content-Type": "image/png" },
        });
      }),
      http.post("https://s3.test/upload", () => new HttpResponse(null, { status: 204 })),
      http.get("https://mapi.storyblok.com/v1/spaces/12345/shared_assets/77/finish_upload", () =>
        HttpResponse.json({ id: 77 }),
      ),
    );

  it("should sign with the privacy from the update body instead of looking it up", async () => {
    const signRequests: URL[] = [];
    replacesFileOf77(signRequests, []);

    await client.sharedAssets.update(77, {
      body: { asset: { is_private: true }, short_filename: "y.png" },
      file: new ArrayBuffer(4),
    });

    // No GET handler is registered, so a lookup would fail the call as unhandled.
    expect(signRequests[0]?.searchParams.get("is_private")).toBe("true");
  });

  it("should send null fields to clear them when replacing the file", async () => {
    const updateRequests: string[] = [];
    replacesFileOf77([], updateRequests);
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/12345/shared_assets/77", () =>
        HttpResponse.json({ id: 77, is_private: false }),
      ),
    );

    await client.sharedAssets.update(77, {
      body: { asset: { alt: null }, short_filename: "y.png" },
      file: new ArrayBuffer(4),
    });

    expect(updateRequests.map((body) => JSON.parse(body))).toEqual([{ asset: { alt: null } }]);
  });

  it("should not accept an id on upload, since only update() replaces a file safely", () => {
    const uploadWithId: SharedAssetUploadRequest = {
      short_filename: "y.png",
      // @ts-expect-error -- an id would make the upload replace that asset's file.
      id: 77,
    };

    expect(uploadWithId.short_filename).toBe("y.png");
  });

  it("should skip the metadata update when every field is undefined", async () => {
    const signRequests: URL[] = [];
    const updateRequests: string[] = [];
    replacesFileOf77(signRequests, updateRequests);
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/12345/shared_assets/77", () =>
        HttpResponse.json({ id: 77, is_private: false }),
      ),
    );

    await client.sharedAssets.update(77, {
      body: { asset: { alt: undefined }, short_filename: "y.png" },
      file: new ArrayBuffer(4),
    });

    expect(updateRequests).toEqual([]);
    expect(signRequests).toHaveLength(1);
  });

  it("should fail without uploading when the API signs a different shared asset", async () => {
    let uploaded = false;
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/12345/shared_assets/77", () =>
        HttpResponse.json({ id: 77, is_private: false }),
      ),
      http.post("https://mapi.storyblok.com/v1/spaces/12345/shared_assets", () =>
        HttpResponse.json({
          id: 1001,
          post_url: "https://s3.test/upload",
          fields: { key: "g/1/y.png", "Content-Type": "image/png" },
        }),
      ),
      http.post("https://s3.test/upload", () => {
        uploaded = true;
        return new HttpResponse(null, { status: 204 });
      }),
    );

    await expect(
      client.sharedAssets.update(77, {
        body: { asset: {}, short_filename: "y.png" },
        file: new ArrayBuffer(4),
      }),
    ).rejects.toThrow("signed asset 1001");
    expect(uploaded).toBe(false);
  });
});
