import { mkdir, rmdir, stat, utimes } from "node:fs/promises";
import { join, parse } from "pathe";
import { CommandError } from "./utils";
import { FileSystemError } from "./utils/error/filesystem-error";
import { getStoryblokGlobalPath, readFile, writeFileAtomic } from "./utils/filesystem";

// `credentials.json` holds the PAT entries and `oauth.json` the OAuth sessions of every
// region. Every mutation rewrites its file whole, so concurrent CLI processes must
// serialize: an interleaved write would drop the other's entry, and dropping a rotated
// refresh token logs the user out for good, because the previous one is already revoked.
// Each file carries its own lock, so a PAT write never waits on a token refresh.
//
// The split is not cosmetic. Released CLIs read `credentials.json` as nothing but a map of
// machine name to PAT entry and treat the first value they find as the logged-in session, so
// an OAuth section in that file leaves them wedged: `logout` sees no password and reports
// "already logged out" while `login` sees a truthy entry and reports "already logged in".
// Keeping OAuth state in its own file means those versions see an empty credentials file and
// behave correctly.
const LOCK_STALE_MS = 30_000;
const LOCK_TOUCH_INTERVAL_MS = LOCK_STALE_MS / 3;
const LOCK_RETRY_INTERVAL_MS = 50;
// Comfortably longer than a token request, so a slow refresh in another process makes
// this one wait rather than fail.
const LOCK_ACQUIRE_TIMEOUT_MS = 90_000;

export const credentialsPath = (): string => join(getStoryblokGlobalPath(), "credentials.json");

export const oauthPath = (): string => join(getStoryblokGlobalPath(), "oauth.json");

const lockPath = (filePath: string): string => `${filePath}.lock`;

const isStale = async (path: string): Promise<boolean> => {
  try {
    const { mtimeMs } = await stat(path);
    return Date.now() - mtimeMs > LOCK_STALE_MS;
  } catch {
    // Gone already; treat it as free rather than stale.
    return false;
  }
};

const removeLockDir = async (path: string): Promise<void> => {
  try {
    await rmdir(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
};

/**
 * Removes a stale lock and returns whether it did. Several waiting processes can observe
 * the same stale lock, and one of them may already hold a fresh lock by the time another
 * gets to remove it. So only the process that creates the reclaim marker removes, and it
 * re-checks staleness first, which a fresh lock fails.
 */
const reclaimStaleLock = async (path: string): Promise<boolean> => {
  const marker = `${path}.reclaim`;
  try {
    await mkdir(marker);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }
    // Another process is reclaiming. A marker left by a process that crashed while
    // reclaiming is collectable the same way a lock is.
    if (await isStale(marker)) {
      await removeLockDir(marker);
    }
    return false;
  }
  try {
    if (!(await isStale(path))) {
      return false;
    }
    await removeLockDir(path);
    return true;
  } finally {
    await removeLockDir(marker);
  }
};

const acquireLock = async (filePath: string): Promise<() => Promise<void>> => {
  const path = lockPath(filePath);
  await mkdir(parse(filePath).dir, { recursive: true });

  const deadline = Date.now() + LOCK_ACQUIRE_TIMEOUT_MS;
  for (;;) {
    try {
      // `mkdir` is atomic on every supported platform: whoever creates the directory
      // holds the lock.
      await mkdir(path);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }
      // A process killed mid-write leaves the lock behind; its mtime stops being
      // refreshed, which is what makes it collectable.
      if ((await isStale(path)) && (await reclaimStaleLock(path))) {
        continue;
      }
      if (Date.now() > deadline) {
        throw new CommandError(
          `Timed out waiting for another Storyblok CLI process to finish updating ${parse(filePath).base}.`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_INTERVAL_MS));
    }
  }

  // Keep the lock fresh while it is held, so a long operation is never mistaken for a
  // crashed one.
  const touch = setInterval(() => {
    const now = new Date();
    void utimes(path, now, now).catch(() => {});
  }, LOCK_TOUCH_INTERVAL_MS);
  touch.unref?.();

  return async () => {
    clearInterval(touch);
    await rmdir(path).catch(() => {});
  };
};

export type CredentialsFile = Record<string, unknown>;

const isCredentialsFile = (value: unknown): value is CredentialsFile =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Reads the credentials file. Returns an empty object when it does not exist yet, cannot be
 * parsed, or holds anything but an object, so a corrupt file never crashes a command. Any
 * other read failure throws: a caller writing back what it read would otherwise replace the
 * file's sessions with nothing.
 */
export const readCredentialsFile = async (filePath: string): Promise<CredentialsFile> => {
  let content: string;
  try {
    content = await readFile(filePath);
  } catch (error) {
    if (error instanceof FileSystemError && error.code === "ENOENT") {
      return {};
    }
    throw error;
  }
  try {
    const parsed: unknown = JSON.parse(content);
    return isCredentialsFile(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

/**
 * Runs `mutate` while holding the credentials-file lock. Use it to span a read and its
 * write across an operation another process must not interleave with, such as
 * exchanging a single-use refresh token.
 */
export const withCredentialsLock = async <T>(
  mutate: () => Promise<T>,
  filePath: string,
): Promise<T> => {
  const release = await acquireLock(filePath);
  try {
    return await mutate();
  } finally {
    await release();
  }
};

/**
 * Read-modify-write of the credentials file under the lock, replacing it atomically.
 */
export const updateCredentialsFile = async (
  mutate: (credentials: CredentialsFile) => CredentialsFile,
  filePath: string,
): Promise<void> =>
  withCredentialsLock(async () => {
    await writeCredentialsFile(mutate(await readCredentialsFile(filePath)), filePath);
  }, filePath);

// Only safe inside `withCredentialsLock`. `updateCredentialsFile` takes the lock itself.
export const writeCredentialsFile = async (
  credentials: CredentialsFile,
  filePath: string,
): Promise<void> => {
  await writeFileAtomic(filePath, JSON.stringify(credentials, null, 2), { mode: 0o600 });
};
