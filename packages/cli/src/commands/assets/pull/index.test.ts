import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import { delay, http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { vol } from "memfs";
import "../index";
import { assetsCommand } from "../command";
import type { AssetListQuery } from "../types";
import { getLogFileContents } from "../../__tests__/helpers";
import {
  assetFileExists,
  folderFileExists,
  makeMockAsset,
  makeMockFolder,
  type MockAsset,
  type MockAssetFolder,
} from "../__tests__/helpers";

vi.spyOn(console, "log");
vi.spyOn(console, "error");
vi.spyOn(console, "warn");

const LOG_PREFIX = "storyblok-assets-pull-";

const server = setupServer();
const preconditions = {
  canFetchRemoteAssetPages(assetPages: MockAsset[][], params: AssetListQuery = {}) {
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/12345/assets", ({ request }) => {
        const url = new URL(request.url);
        const matchesAllParams = Object.entries(params).every(
          ([key, value]) => url.searchParams.get(key) === String(value),
        );
        const page = Number(url.searchParams.get("page") ?? 1);
        const perPage = assetPages.length > 1 ? assetPages[0].length : 100;
        const total = assetPages.flat().length;
        const assets = matchesAllParams ? assetPages[page - 1] || [] : [];
        return HttpResponse.json(
          { assets },
          {
            headers: {
              Total: String(total),
              "Per-Page": String(perPage),
            },
          },
        );
      }),
    );
  },
  failsToFetchRemoteAssetPages() {
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/12345/assets", () =>
        HttpResponse.json({ message: "Internal Server Error" }, { status: 500 }),
      ),
    );
  },
  canFetchRemoteFolders(folders: MockAssetFolder[]) {
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/12345/asset_folders", () =>
        HttpResponse.json({ asset_folders: folders }),
      ),
    );
  },
  failsToFetchRemoteFolders() {
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/12345/asset_folders", () =>
        HttpResponse.json({ message: "Internal Server Error" }, { status: 500 }),
      ),
    );
  },
  refusesRemoteFoldersForMissingScope() {
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/12345/asset_folders", () =>
        HttpResponse.json(
          { error: "Insufficient scope: asset_folders:read is required" },
          { status: 403 },
        ),
      ),
    );
  },
  refusesRemoteAssetPagesForMissingScope() {
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/12345/assets", () =>
        HttpResponse.json(
          { error: "Insufficient scope: assets:read is required" },
          { status: 403 },
        ),
      ),
    );
  },
  canDownloadAssets(assets: MockAsset[]) {
    for (const asset of assets) {
      server.use(http.get(asset.filename, () => HttpResponse.text("binary-content")));
    }
  },
  failsToDownloadAsset(asset: MockAsset) {
    server.use(
      http.get(asset.filename, () =>
        HttpResponse.json({ message: "Internal Server Error" }, { status: 500 }),
      ),
    );
  },
  canDownloadPrivateAsset(signedUrl: string, content = "private-binary-content") {
    server.use(http.get(signedUrl, () => HttpResponse.text(content)));
  },
  failsToSaveAsset() {
    const writeError = new Error("Simulated write failure") as NodeJS.ErrnoException;
    writeError.code = "EACCES";
    writeError.syscall = "write";
    vi.spyOn(fs, "writeFile").mockRejectedValue(writeError);
  },
  failsToSaveFolder() {
    const writeError = new Error("Simulated write failure") as NodeJS.ErrnoException;
    writeError.code = "EACCES";
    writeError.syscall = "write";
    vi.spyOn(fs, "writeFile").mockRejectedValue(writeError);
  },
  canFetchSignedUrl(signedUrl: string) {
    server.use(
      http.get("https://api.storyblok.com/v2/cdn/assets/me", () => {
        return HttpResponse.json({ asset: { signed_url: signedUrl } });
      }),
    );
  },
  failsToFetchSignedUrl() {
    server.use(
      http.get("https://api.storyblok.com/v2/cdn/assets/me", () => {
        return HttpResponse.json({ message: "Unauthorized" }, { status: 401 });
      }),
    );
  },
  rejectsAssetTokenSlowly() {
    const signedUrlRequests: string[] = [];
    server.use(
      http.get("https://api.storyblok.com/v2/cdn/assets/me", async ({ request }) => {
        signedUrlRequests.push(request.url);
        // Every request but the first is still in flight when the first one fails.
        if (signedUrlRequests.length > 1) {
          await delay(50);
        }
        return HttpResponse.json({ message: "Unauthorized" }, { status: 401 });
      }),
    );
    return signedUrlRequests;
  },
  hasReadableLibraries(libraries: { id: number; name: string }[], onListed?: () => void) {
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/12345/shared_asset_folders", () => {
        onListed?.();
        return HttpResponse.json({
          shared_asset_folders: libraries.map((library) => ({
            id: library.id,
            name: library.name,
            parent_id: null,
            uuid: `u${library.id}`,
            asset_folder_access: [{ space_id: 12345, access_level: "read" }],
          })),
        });
      }),
    );
  },
  canFetchSharedAssetPages(assets: MockAsset[], onListed?: () => void) {
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/12345/shared_assets", () => {
        onListed?.();
        return HttpResponse.json(
          { assets },
          { headers: { Total: String(assets.length), "Per-Page": "100" } },
        );
      }),
    );
  },
  sharedAssetResolves(asset: MockAsset) {
    server.use(
      http.get(`https://mapi.storyblok.com/v1/spaces/12345/shared_assets/${asset.id}`, () =>
        HttpResponse.json(asset),
      ),
    );
  },
  forbidsLibraryDiscovery(error = "This endpoint does not support this token type") {
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/12345/shared_asset_folders", () =>
        HttpResponse.json({ error }, { status: 403 }),
      ),
    );
  },
  forbidsLibraryDiscoveryForAnotherReason() {
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/12345/shared_asset_folders", () =>
        HttpResponse.json(
          { error: "This token is restricted to specific spaces" },
          { status: 403 },
        ),
      ),
    );
  },
  hasLocalStoriesReferencing(assetIds: number[]) {
    vol.fromJSON({
      ".storyblok/stories/12345/home_uuid.json": JSON.stringify({
        id: 1,
        uuid: "uuid",
        content: {
          component: "page",
          body: assetIds.map((id) => ({ component: "hero", image: { fieldtype: "asset", id } })),
        },
      }),
    });
  },
};

describe("assets pull command", () => {
  beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
  afterEach(() => {
    vi.resetAllMocks();
    vi.clearAllMocks();
    vol.reset();
    server.resetHandlers();
    process.exitCode = undefined;
  });
  afterAll(() => server.close());

  it("should pull all assets", async () => {
    const assets = [makeMockAsset(), makeMockAsset(), makeMockAsset()];
    preconditions.canFetchRemoteFolders([]);
    preconditions.canFetchRemoteAssetPages([assets]);
    preconditions.canDownloadAssets(assets);

    await assetsCommand.parseAsync(["node", "test", "pull", "--space", "12345"]);

    expect(assets.every(assetFileExists)).toBeTruthy();
    // Report
    const reportFile = Object.entries(vol.toJSON()).find(([filename]) =>
      filename.includes("reports/12345/storyblok-assets-pull-"),
    )?.[1];
    expect(JSON.parse(reportFile || "{}")).toEqual({
      status: "SUCCESS",
      meta: {
        runId: expect.any(String),
        command: "storyblok assets pull",
        cliVersion: expect.any(String),
        startedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
        endedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
        durationMs: expect.any(Number),
        logPath: expect.any(String),
        config: expect.any(Object),
      },
      summary: {
        folderResults: {
          failed: 0,
          succeeded: 0,
          total: 0,
        },
        fetchAssetPagesResults: {
          failed: 0,
          succeeded: 1,
          total: 1,
        },
        fetchAssetsResults: {
          failed: 0,
          succeeded: 3,
          total: 3,
        },
        saveResults: {
          failed: 0,
          succeeded: 3,
          total: 3,
        },
      },
    });
    // Logging
    const logFile = getLogFileContents(LOG_PREFIX);
    expect(logFile).toContain("Fetched assets page 1 of 1");
    expect(logFile).toMatch(new RegExp(`Fetched asset.*?"assetId":${assets[0].id}`));
    expect(logFile).toMatch(new RegExp(`Fetched asset.*?"assetId":${assets[1].id}`));
    expect(logFile).toMatch(new RegExp(`Fetched asset.*?"assetId":${assets[2].id}`));
    expect(logFile).toMatch(new RegExp(`Saved asset.*?"assetId":${assets[0].id}`));
    expect(logFile).toMatch(new RegExp(`Saved asset.*?"assetId":${assets[1].id}`));
    expect(logFile).toMatch(new RegExp(`Saved asset.*?"assetId":${assets[2].id}`));
    expect(logFile).toContain("Pulling assets finished");
    expect(logFile).toContain('"fetchAssetPages":{"total":1,"succeeded":1,"failed":0}');
    expect(logFile).toContain('"fetchAssets":{"total":3,"succeeded":3,"failed":0}');
    expect(logFile).toContain('"save":{"total":3,"succeeded":3,"failed":0}');
    // UI
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("Pull results: 3 assets pulled"),
    );
    expect(process.exitCode).toBe(0);
  });

  it("should pull asset folders", async () => {
    const folders = [makeMockFolder(), makeMockFolder()];
    preconditions.canFetchRemoteFolders(folders);
    preconditions.canFetchRemoteAssetPages([[]]);

    await assetsCommand.parseAsync(["node", "test", "pull", "--space", "12345"]);

    expect(folders.every(folderFileExists)).toBeTruthy();
    const reportFile = Object.entries(vol.toJSON()).find(([filename]) =>
      filename.includes("reports/12345/storyblok-assets-pull-"),
    )?.[1];
    const report = JSON.parse(reportFile || "{}");
    expect(report.summary.folderResults).toEqual({
      total: 2,
      succeeded: 2,
      failed: 0,
    });
  });

  it("should handle dry run mode correctly", async () => {
    const folders = [makeMockFolder()];
    const assets = [makeMockAsset(), makeMockAsset()];
    preconditions.canFetchRemoteFolders(folders);
    preconditions.canFetchRemoteAssetPages([assets]);
    preconditions.canDownloadAssets(assets);

    await assetsCommand.parseAsync(["node", "test", "pull", "--space", "12345", "--dry-run"]);

    expect(assets.every((a) => assetFileExists(a) === false)).toBeTruthy();
    expect(folders.every((f) => folderFileExists(f) === false)).toBeTruthy();
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("DRY RUN MODE ENABLED"));
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("Pull results: 2 assets pulled"),
    );
    expect(process.exitCode).toBe(0);
  });

  it("should only pull assets matching the given filters", async () => {
    const assets = [makeMockAsset(), makeMockAsset(), makeMockAsset()];
    preconditions.canFetchRemoteFolders([]);
    preconditions.canFetchRemoteAssetPages([assets], {
      in_folder: -1,
    });
    preconditions.canDownloadAssets(assets);

    await assetsCommand.parseAsync([
      "node",
      "test",
      "pull",
      "--space",
      "12345",
      "--query",
      "in_folder=-1",
    ]);

    expect(assets.every(assetFileExists)).toBeTruthy();
  });

  it("should handle file system write errors when saving an asset", async () => {
    const assets = [makeMockAsset()];
    preconditions.canFetchRemoteFolders([]);
    preconditions.canFetchRemoteAssetPages([assets]);
    preconditions.canDownloadAssets(assets);
    preconditions.failsToSaveAsset();

    await assetsCommand.parseAsync(["node", "test", "pull", "--space", "12345"]);

    expect(assetFileExists(assets[0])).toBeFalsy();
    // Logging
    const logFile = getLogFileContents(LOG_PREFIX);
    expect(logFile).toContain("Permission denied while accessing the file");
    expect(logFile).toContain('"fetchAssetPages":{"total":1,"succeeded":1,"failed":0}');
    expect(logFile).toContain('"fetchAssets":{"total":1,"succeeded":1,"failed":0}');
    expect(logFile).toContain('"save":{"total":1,"succeeded":0,"failed":1}');
    expect(process.exitCode).toBe(1);
  });

  it("should handle error fetching the remote assets list", async () => {
    preconditions.failsToFetchRemoteAssetPages();
    preconditions.canFetchRemoteFolders([]);
    preconditions.canDownloadAssets([]);

    await assetsCommand.parseAsync(["node", "test", "pull", "--space", "12345"]);

    const logFile = getLogFileContents(LOG_PREFIX);
    expect(logFile).toContain("Internal Server Error");
    expect(logFile).toContain('"fetchAssetPages":{"total":1,"succeeded":0,"failed":1}');
    expect(logFile).toContain('"fetchAssets":{"total":0,"succeeded":0,"failed":0}');
    expect(logFile).toContain('"save":{"total":0,"succeeded":0,"failed":0}');
    expect(process.exitCode).toBe(1);
  });

  it("should handle error downloading an asset", async () => {
    const assets = [makeMockAsset(), makeMockAsset()];
    preconditions.canFetchRemoteFolders([]);
    preconditions.canFetchRemoteAssetPages([assets]);
    preconditions.canDownloadAssets([assets[0]]);
    preconditions.failsToDownloadAsset(assets[1]);

    await assetsCommand.parseAsync(["node", "test", "pull", "--space", "12345"]);

    const logFile = getLogFileContents(LOG_PREFIX);
    expect(logFile).toContain(`Failed to download ${assets[1].filename}`);
    expect(logFile).toContain('"fetchAssetPages":{"total":1,"succeeded":1,"failed":0}');
    expect(logFile).toContain('"fetchAssets":{"total":2,"succeeded":1,"failed":1}');
    expect(logFile).toContain('"save":{"total":1,"succeeded":1,"failed":0}');
    expect(assetFileExists(assets[0])).toBeTruthy();
    expect(assetFileExists(assets[1])).toBeFalsy();
    expect(process.exitCode).toBe(1);
  });

  it("should show the remedy and stop when the credential cannot list folders", async () => {
    const asset = makeMockAsset();
    preconditions.refusesRemoteFoldersForMissingScope();
    preconditions.canFetchRemoteAssetPages([[asset]]);
    preconditions.canDownloadAssets([asset]);

    await assetsCommand.parseAsync(["node", "test", "pull", "--space", "12345"]);

    expect(
      vi
        .mocked(console.error)
        .mock.calls.flat()
        .some((arg) => typeof arg === "string" && arg.includes('missing the "asset_folders:read"')),
    ).toBe(true);
    expect(assetFileExists(asset)).toBe(false);
    expect(process.exitCode).toBe(1);
  });

  it("should show the remedy when the credential cannot list assets", async () => {
    preconditions.canFetchRemoteFolders([]);
    preconditions.refusesRemoteAssetPagesForMissingScope();

    await assetsCommand.parseAsync(["node", "test", "pull", "--space", "12345"]);

    expect(
      vi
        .mocked(console.error)
        .mock.calls.flat()
        .some((arg) => typeof arg === "string" && arg.includes('missing the "assets:read"')),
    ).toBe(true);
    expect(process.exitCode).toBe(1);
  });

  it("should handle error fetching folders", async () => {
    preconditions.failsToFetchRemoteFolders();
    preconditions.canFetchRemoteAssetPages([[]]);
    preconditions.canDownloadAssets([]);

    await assetsCommand.parseAsync(["node", "test", "pull", "--space", "12345"]);

    const logFile = getLogFileContents(LOG_PREFIX);
    expect(logFile).toContain("Internal Server Error");
    expect(logFile).toContain('"folderResults":{"total":1,"succeeded":0,"failed":1}');
    expect(process.exitCode).toBe(1);
  });

  it("should handle error saving folders", async () => {
    const folders = [makeMockFolder()];
    preconditions.canFetchRemoteFolders(folders);
    preconditions.canFetchRemoteAssetPages([[]]);
    preconditions.canDownloadAssets([]);
    preconditions.failsToSaveFolder();

    await assetsCommand.parseAsync(["node", "test", "pull", "--space", "12345"]);

    const logFile = getLogFileContents(LOG_PREFIX);
    expect(logFile).toContain("Permission denied while accessing the file");
    expect(logFile).toContain('"folderResults":{"total":1,"succeeded":0,"failed":1}');
    expect(process.exitCode).toBe(1);
  });

  it("should handle pulling zero assets", async () => {
    preconditions.canFetchRemoteFolders([]);
    preconditions.canFetchRemoteAssetPages([[]]);
    preconditions.canDownloadAssets([]);

    await assetsCommand.parseAsync(["node", "test", "pull", "--space", "12345"]);

    const logFile = getLogFileContents(LOG_PREFIX);
    expect(logFile).toContain('"fetchAssetPages":{"total":1,"succeeded":1,"failed":0}');
    expect(logFile).toContain('"fetchAssets":{"total":0,"succeeded":0,"failed":0}');
    expect(logFile).toContain('"save":{"total":0,"succeeded":0,"failed":0}');
    expect(process.exitCode).toBe(0);
  });

  it("should pull private assets with asset token", async () => {
    const privateAsset = makeMockAsset({ is_private: true });
    preconditions.canFetchRemoteFolders([]);
    preconditions.canFetchRemoteAssetPages([[privateAsset]]);
    const signedUrl = "https://signed-download-url.s3.amazonaws.com/asset.png?signature=xyz";
    preconditions.canFetchSignedUrl(signedUrl);
    preconditions.canDownloadPrivateAsset(signedUrl);

    await assetsCommand.parseAsync([
      "node",
      "test",
      "pull",
      "--space",
      "12345",
      "--asset-token",
      "test-asset-token",
    ]);

    expect(assetFileExists(privateAsset)).toBeTruthy();
    const logFile = getLogFileContents(LOG_PREFIX);
    expect(logFile).toContain('"fetchAssets":{"total":1,"succeeded":1,"failed":0}');
    expect(logFile).toContain('"save":{"total":1,"succeeded":1,"failed":0}');
    expect(process.exitCode).toBe(0);
  });

  it("should fetch a private asset's signed URL from the region of the space", async () => {
    const usSpaceId = "1500000";
    const privateAsset = makeMockAsset({ is_private: true });
    server.use(
      http.get(`https://mapi.storyblok.com/v1/spaces/${usSpaceId}/asset_folders`, () =>
        HttpResponse.json({ asset_folders: [] }),
      ),
      http.get(`https://mapi.storyblok.com/v1/spaces/${usSpaceId}/assets`, () =>
        HttpResponse.json({ assets: [privateAsset] }, { headers: { Total: "1" } }),
      ),
      http.get("https://api-us.storyblok.com/v2/cdn/assets/me", () =>
        HttpResponse.json({ asset: { signed_url: "https://signed.example.com/asset.png" } }),
      ),
    );
    preconditions.canDownloadPrivateAsset("https://signed.example.com/asset.png");

    await assetsCommand.parseAsync([
      "node",
      "test",
      "pull",
      "--space",
      usSpaceId,
      "--asset-token",
      "test-asset-token",
    ]);

    const logFile = getLogFileContents(LOG_PREFIX);
    expect(logFile).toContain('"fetchAssets":{"total":1,"succeeded":1,"failed":0}');
  });

  it("should fail to pull private assets without asset token", async () => {
    const privateAsset = makeMockAsset({ is_private: true });
    preconditions.canFetchRemoteFolders([]);
    preconditions.canFetchRemoteAssetPages([[privateAsset]]);

    await assetsCommand.parseAsync(["node", "test", "pull", "--space", "12345"]);

    expect(assetFileExists(privateAsset)).toBeFalsy();
    const logFile = getLogFileContents(LOG_PREFIX);
    expect(logFile).toContain("is private but no asset token was provided");
    expect(logFile).toContain('"fetchAssets":{"total":1,"succeeded":0,"failed":1}');
    expect(logFile).toContain('"save":{"total":0,"succeeded":0,"failed":0}');
    expect(process.exitCode).toBe(1);
  });

  it("should handle invalid asset token for private assets", async () => {
    const privateAsset = makeMockAsset({ is_private: true });
    preconditions.canFetchRemoteFolders([]);
    preconditions.canFetchRemoteAssetPages([[privateAsset]]);
    preconditions.failsToFetchSignedUrl();

    await assetsCommand.parseAsync([
      "node",
      "test",
      "pull",
      "--space",
      "12345",
      "--asset-token",
      "invalid-token",
    ]);

    expect(assetFileExists(privateAsset)).toBeFalsy();
    const logFile = getLogFileContents(LOG_PREFIX);
    // The asset token made the failed request, not the session's credential.
    expect(logFile).not.toContain("personal access token");
    expect(logFile).not.toContain("storyblok logout");
    expect(
      vi
        .mocked(console.error)
        .mock.calls.flat()
        .some(
          (arg) =>
            typeof arg === "string" &&
            arg.includes("The asset token passed with `--asset-token` was rejected"),
        ),
    ).toBe(true);
    expect(logFile).toContain('"httpCode":401');
    expect(logFile).toContain('"fetchAssets":{"total":1,"succeeded":0,"failed":1}');
    expect(logFile).toContain('"save":{"total":0,"succeeded":0,"failed":0}');
    expect(process.exitCode).toBe(1);
  });

  it("should stop downloading private assets once the asset token is rejected", async () => {
    const privateAssets = Array.from({ length: 30 }, () => makeMockAsset({ is_private: true }));
    preconditions.canFetchRemoteFolders([]);
    preconditions.canFetchRemoteAssetPages([privateAssets]);
    const signedUrlRequests = preconditions.rejectsAssetTokenSlowly();

    await assetsCommand.parseAsync([
      "node",
      "test",
      "pull",
      "--space",
      "12345",
      "--asset-token",
      "invalid-token",
    ]);

    expect(signedUrlRequests.length).toBeLessThan(privateAssets.length);
    const notSent = privateAssets.length - signedUrlRequests.length;
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining(
        `0 assets pulled, ${signedUrlRequests.length} assets failed, ${notSent} not sent`,
      ),
    );
    expect(process.exitCode).toBe(1);
  });

  it("should handle mixed private and public assets", async () => {
    const publicAsset = makeMockAsset();
    const privateAsset = makeMockAsset({ is_private: true });
    const signedUrl =
      "https://signed-download-url.s3.amazonaws.com/private-asset.png?signature=xyz";
    preconditions.canFetchRemoteFolders([]);
    preconditions.canFetchRemoteAssetPages([[publicAsset, privateAsset]]);
    preconditions.canDownloadAssets([publicAsset]);
    preconditions.canFetchSignedUrl(signedUrl);
    preconditions.canDownloadPrivateAsset(signedUrl);

    await assetsCommand.parseAsync([
      "node",
      "test",
      "pull",
      "--space",
      "12345",
      "--asset-token",
      "test-asset-token",
    ]);

    expect(assetFileExists(publicAsset)).toBeTruthy();
    expect(assetFileExists(privateAsset)).toBeTruthy();
    const logFile = getLogFileContents(LOG_PREFIX);
    expect(logFile).toContain('"fetchAssets":{"total":2,"succeeded":2,"failed":0}');
    expect(logFile).toContain('"save":{"total":2,"succeeded":2,"failed":0}');
    expect(process.exitCode).toBe(0);
  });

  describe("shared library targets", () => {
    const writtenPaths = () => Object.keys(vol.toJSON()).map((p) => p.replace(/\\/g, "/"));

    it("pull --target=shared writes each readable library into shared/<id>/", async () => {
      const libraryAsset = {
        id: 90,
        filename: "https://a.storyblok.com/g/1/x.png",
        asset_folder_id: 7,
      };
      preconditions.hasReadableLibraries([{ id: 7, name: "Brand" }]);
      preconditions.canFetchSharedAssetPages([libraryAsset]);
      preconditions.canDownloadAssets([libraryAsset]);

      await assetsCommand.parseAsync([
        "node",
        "test",
        "pull",
        "--space",
        "12345",
        "--target",
        "shared",
      ]);

      expect(writtenPaths().some((p) => p.includes("assets/shared/7/x_90"))).toBe(true);
      expect(process.exitCode).toBe(0);
    });

    it("pull --target=space makes no shared calls", async () => {
      const sharedSpy = vi.fn();
      preconditions.canFetchRemoteFolders([]);
      preconditions.canFetchRemoteAssetPages([[makeMockAsset()]]);
      preconditions.canDownloadAssets([makeMockAsset({ id: 1 })]);
      preconditions.hasReadableLibraries([{ id: 7, name: "Brand" }], sharedSpy);

      await assetsCommand.parseAsync([
        "node",
        "test",
        "pull",
        "--space",
        "12345",
        "--target",
        "space",
      ]);

      expect(sharedSpy).not.toHaveBeenCalled();
    });

    it("pull --target=all writes both the space library and every readable library", async () => {
      const spaceAsset = makeMockAsset();
      const libraryAsset = {
        id: 90,
        filename: "https://a.storyblok.com/g/1/x.png",
        asset_folder_id: 7,
      };
      preconditions.canFetchRemoteFolders([]);
      preconditions.canFetchRemoteAssetPages([[spaceAsset]]);
      preconditions.canDownloadAssets([spaceAsset]);
      preconditions.hasReadableLibraries([{ id: 7, name: "Brand" }]);
      preconditions.canFetchSharedAssetPages([libraryAsset]);
      preconditions.canDownloadAssets([libraryAsset]);

      await assetsCommand.parseAsync([
        "node",
        "test",
        "pull",
        "--space",
        "12345",
        "--target",
        "all",
      ]);

      expect(assetFileExists(spaceAsset)).toBeTruthy();
      expect(writtenPaths().some((p) => p.includes("assets/shared/7/x_90"))).toBe(true);
    });

    it("pull with-referenced pulls space assets and only referenced shared assets", async () => {
      const spaceAsset = makeMockAsset({ id: 42 });
      const sharedAsset = {
        id: 90,
        filename: "https://a.storyblok.com/g/1/x.png",
        asset_folder_id: 7,
      };
      preconditions.hasLocalStoriesReferencing([42, 90]);
      preconditions.canFetchRemoteFolders([]);
      preconditions.canFetchRemoteAssetPages([[spaceAsset]]);
      preconditions.canDownloadAssets([spaceAsset]);
      preconditions.sharedAssetResolves(sharedAsset);
      preconditions.hasReadableLibraries([{ id: 7, name: "Brand" }]);
      preconditions.canDownloadAssets([sharedAsset]);

      await assetsCommand.parseAsync(["node", "test", "pull", "--space", "12345"]);

      expect(writtenPaths().some((p) => p.includes("assets/shared/7/x_90"))).toBe(true);
    });

    it("pull with-referenced with no local stories makes no shared calls", async () => {
      const sharedSpy = vi.fn();
      preconditions.canFetchRemoteFolders([]);
      preconditions.canFetchRemoteAssetPages([[makeMockAsset()]]);
      preconditions.canDownloadAssets([makeMockAsset({ id: 1 })]);
      preconditions.hasReadableLibraries([{ id: 7, name: "Brand" }], sharedSpy);

      await assetsCommand.parseAsync(["node", "test", "pull", "--space", "12345"]);

      expect(sharedSpy).not.toHaveBeenCalled();
    });

    it.each([
      "This endpoint does not support this token type",
      "Insufficient scope: asset_folders:read is required",
    ])(
      "should pull space assets and warn when referenced-library discovery is refused with %j",
      async (refusal) => {
        const spaceAsset = makeMockAsset({ id: 42 });
        preconditions.hasLocalStoriesReferencing([42, 90]);
        preconditions.canFetchRemoteFolders([]);
        preconditions.canFetchRemoteAssetPages([[spaceAsset]]);
        preconditions.canDownloadAssets([spaceAsset]);
        preconditions.sharedAssetResolves({
          id: 90,
          filename: "https://a.storyblok.com/g/1/x.png",
          asset_folder_id: 7,
        });
        preconditions.forbidsLibraryDiscovery(refusal);

        await assetsCommand.parseAsync(["node", "test", "pull", "--space", "12345"]);

        expect(assetFileExists(spaceAsset)).toBeTruthy();
        expect(console.warn).toHaveBeenCalledWith(
          expect.stringContaining("Shared libraries are unavailable"),
        );
        expect(process.exitCode).toBe(0);
      },
    );

    it("should name the missing permission and the remedy when referenced-library discovery lacks it", async () => {
      const spaceAsset = makeMockAsset({ id: 42 });
      preconditions.hasLocalStoriesReferencing([42, 90]);
      preconditions.canFetchRemoteFolders([]);
      preconditions.canFetchRemoteAssetPages([[spaceAsset]]);
      preconditions.canDownloadAssets([spaceAsset]);
      preconditions.sharedAssetResolves({
        id: 90,
        filename: "https://a.storyblok.com/g/1/x.png",
        asset_folder_id: 7,
      });
      preconditions.forbidsLibraryDiscovery("Insufficient scope: asset_folders:read is required");

      await assetsCommand.parseAsync(["node", "test", "pull", "--space", "12345"]);

      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining(
          'Shared libraries are unavailable, so referenced library assets are skipped. Your personal access token is missing the "asset_folders:read" scope.',
        ),
      );
    });

    it("should fail rather than degrade when referenced-library discovery fails for a non-token-type reason", async () => {
      const spaceAsset = makeMockAsset({ id: 42 });
      preconditions.hasLocalStoriesReferencing([42, 90]);
      preconditions.canFetchRemoteFolders([]);
      preconditions.canFetchRemoteAssetPages([[spaceAsset]]);
      preconditions.canDownloadAssets([spaceAsset]);
      preconditions.sharedAssetResolves({
        id: 90,
        filename: "https://a.storyblok.com/g/1/x.png",
        asset_folder_id: 7,
      });
      preconditions.forbidsLibraryDiscoveryForAnotherReason();

      await assetsCommand.parseAsync(["node", "test", "pull", "--space", "12345"]);

      expect(console.warn).not.toHaveBeenCalledWith(
        expect.stringContaining("Shared libraries are unavailable"),
      );
      expect(process.exitCode).toBe(1);
    });

    it("should fail when libraries were explicitly requested but are forbidden", async () => {
      preconditions.forbidsLibraryDiscovery();

      await assetsCommand.parseAsync([
        "node",
        "test",
        "pull",
        "--space",
        "12345",
        "--target",
        "shared",
      ]);

      expect(
        vi
          .mocked(console.error)
          .mock.calls.flat()
          .some(
            (arg) => typeof arg === "string" && arg.includes("This command is not available with"),
          ),
      ).toBe(true);
      expect(process.exitCode).toBe(1);
    });

    it("rejects an invalid --target value", async () => {
      const pull = assetsCommand.commands.find((command) => command.name() === "pull")!;
      pull.exitOverride();

      await expect(
        assetsCommand.parseAsync(["node", "test", "pull", "--space", "12345", "--target", "bogus"]),
      ).rejects.toThrow(/Allowed choices/i);
    });
  });
});
