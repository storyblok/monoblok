import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fs, vol } from "memfs";
import { mkdir, utimes } from "node:fs/promises";
import {
  credentialsPath as resolveCredentialsPath,
  oauthPath as resolveOAuthPath,
  readCredentialsFile,
  updateCredentialsFile,
  withCredentialsLock,
} from "./credentials-file";
import { getStoryblokGlobalPath } from "./utils/filesystem";

vi.mock("node:fs");
vi.mock("node:fs/promises");

const credentialsPath = resolveCredentialsPath();

describe("credentials file", () => {
  beforeEach(() => vol.reset());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("should keep both entries when two writers update it at the same time", async () => {
    await Promise.all([
      updateCredentialsFile((credentials) => ({ ...credentials, pat: "token" }), credentialsPath),
      updateCredentialsFile(
        (credentials) => ({ ...credentials, oauth: { eu: {} } }),
        credentialsPath,
      ),
    ]);

    expect(await readCredentialsFile(credentialsPath)).toEqual({ pat: "token", oauth: { eu: {} } });
  });

  it("should write the file readable only by its owner and leave no temp file behind", async () => {
    await updateCredentialsFile(() => ({ pat: "token" }), credentialsPath);

    expect(vol.statSync(credentialsPath).mode & 0o777).toBe(0o600);
    // Compare by name: memfs keys drop the Windows drive letter.
    const written = Object.keys(vol.toJSON()).map((path) => path.split(/[\\/]/).pop());
    expect(written).toEqual(["credentials.json"]);
  });

  it("should tighten the permissions of a file that was already too permissive", async () => {
    vol.fromJSON({ [credentialsPath]: JSON.stringify({ pat: "token" }) });
    vol.chmodSync(credentialsPath, 0o644);

    await updateCredentialsFile(
      (credentials) => ({ ...credentials, extra: true }),
      credentialsPath,
    );

    expect(vol.statSync(credentialsPath).mode & 0o777).toBe(0o600);
  });

  it("should reclaim a lock left behind by a crashed process", async () => {
    await mkdir(getStoryblokGlobalPath(), { recursive: true });
    await mkdir(`${credentialsPath}.lock`);
    const longAgo = new Date(Date.now() - 60_000);
    await utimes(`${credentialsPath}.lock`, longAgo, longAgo);

    await updateCredentialsFile(() => ({ pat: "token" }), credentialsPath);

    expect(await readCredentialsFile(credentialsPath)).toEqual({ pat: "token" });
  });

  it("should let only one of several waiting processes reclaim a stale lock", async () => {
    await mkdir(getStoryblokGlobalPath(), { recursive: true });
    await mkdir(`${credentialsPath}.lock`);
    const longAgo = new Date(Date.now() - 60_000);
    await utimes(`${credentialsPath}.lock`, longAgo, longAgo);
    // Hold back the first removal, so another waiter takes the lock before it lands.
    const removeDirectory = fs.promises.rmdir.bind(fs.promises);
    let isFirstRemoval = true;
    vi.spyOn(fs.promises, "rmdir").mockImplementation(async (path) => {
      if (isFirstRemoval) {
        isFirstRemoval = false;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      return removeDirectory(path);
    });
    let holders = 0;
    let maxHolders = 0;
    const holdLock = () =>
      withCredentialsLock(async () => {
        holders += 1;
        maxHolders = Math.max(maxHolders, holders);
        await new Promise((resolve) => setTimeout(resolve, 30));
        holders -= 1;
      }, credentialsPath);

    await Promise.all([holdLock(), holdLock(), holdLock()]);

    expect(maxHolders).toBe(1);
  });

  it("should fail rather than spin when a stale lock cannot be removed", async () => {
    await mkdir(getStoryblokGlobalPath(), { recursive: true });
    await mkdir(`${credentialsPath}.lock`);
    const longAgo = new Date(Date.now() - 60_000);
    await utimes(`${credentialsPath}.lock`, longAgo, longAgo);
    vi.spyOn(fs.promises, "rmdir").mockRejectedValueOnce(
      Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" }),
    );

    await expect(updateCredentialsFile(() => ({ pat: "token" }), credentialsPath)).rejects.toThrow(
      "EACCES",
    );
  });

  it("should name the locked file when waiting for another process times out", async () => {
    vi.useFakeTimers();
    const oauthPath = resolveOAuthPath();
    const held = Promise.withResolvers<void>();
    const holder = withCredentialsLock(() => held.promise, oauthPath);
    await vi.advanceTimersByTimeAsync(0);

    const waiter = expect(updateCredentialsFile(() => ({}), oauthPath)).rejects.toThrow(
      /updating oauth\.json/,
    );
    await vi.advanceTimersByTimeAsync(91_000);
    await waiter;

    held.resolve();
    await holder;
  });

  it("should leave no temp file behind when writing it fails", async () => {
    const openFile = fs.promises.open.bind(fs.promises);
    vi.spyOn(fs.promises, "open").mockImplementation(async (...args) => {
      const handle = await openFile(...args);
      handle.writeFile = () => Promise.reject(new Error("ENOSPC: no space left on device"));
      return handle;
    });

    await expect(updateCredentialsFile(() => ({ pat: "token" }), credentialsPath)).rejects.toThrow(
      "ENOSPC",
    );

    expect(Object.keys(vol.toJSON()).filter((path) => path.endsWith(".tmp"))).toEqual([]);
  });

  it.each(["null", "[]", '"text"', "42"])(
    "should read a file holding %s as empty rather than as its value",
    async (content) => {
      vol.fromJSON({ [credentialsPath]: content });

      expect(await readCredentialsFile(credentialsPath)).toEqual({});
    },
  );

  it("should read a corrupt file as empty rather than throwing", async () => {
    vol.fromJSON({ [credentialsPath]: "{ truncated" });

    expect(await readCredentialsFile(credentialsPath)).toEqual({});
  });

  it("should read a missing file as empty", async () => {
    expect(await readCredentialsFile(credentialsPath)).toEqual({});
  });

  it.each(["EACCES", "EIO", "EMFILE"])(
    "should fail rather than read the file as empty when reading it fails with %s",
    async (code) => {
      vol.fromJSON({ [credentialsPath]: JSON.stringify({ pat: "token" }) });
      vi.spyOn(fs.promises, "readFile").mockRejectedValueOnce(
        Object.assign(new Error(`${code}: read failed`), { code }),
      );

      await expect(readCredentialsFile(credentialsPath)).rejects.toMatchObject({ code });
    },
  );

  it("should not rewrite the file from a failed read", async () => {
    vol.fromJSON({ [credentialsPath]: JSON.stringify({ pat: "token" }) });
    vi.spyOn(fs.promises, "readFile").mockRejectedValueOnce(
      Object.assign(new Error("EIO: read failed"), { code: "EIO" }),
    );

    await expect(
      updateCredentialsFile((credentials) => ({ ...credentials, other: "x" }), credentialsPath),
    ).rejects.toMatchObject({ code: "EIO" });
    expect(JSON.parse(vol.readFileSync(credentialsPath, "utf8") as string)).toEqual({
      pat: "token",
    });
  });
});
