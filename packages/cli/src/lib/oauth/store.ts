import { unlink } from "node:fs/promises";
import { type RegionCode, regionCodes } from "../../constants";
import {
  oauthPath,
  readCredentialsFile,
  withCredentialsLock,
  writeCredentialsFile,
} from "../../credentials-file";
import { FileSystemError } from "../../utils/error/filesystem-error";
import { isRecord } from "../../utils/object";

export interface OAuthTokens {
  access_token: string;
  refresh_token?: string;
  expires_at: string;
}

export interface OAuthGrantSpace {
  id: number;
  region: string;
}

export interface OAuthSession {
  region: RegionCode;
  tokens: OAuthTokens;
  // An empty list means the grant is not restricted to spaces.
  spaces: OAuthGrantSpace[];
}

const FILE_VERSION = 1;

const isRegionCode = (value: unknown): value is RegionCode =>
  regionCodes.some((code) => code === value);

// A file in any other shape or version holds no login.
const isSessionFile = (
  file: Record<string, unknown>,
): file is Record<string, unknown> & OAuthSession =>
  file.version === FILE_VERSION &&
  isRegionCode(file.region) &&
  isRecord(file.tokens) &&
  typeof file.tokens.access_token === "string" &&
  typeof file.tokens.expires_at === "string" &&
  Array.isArray(file.spaces);

/** The stored OAuth login. Fails with a remedy naming the file when it cannot be read. */
export const readOAuthSession = async (): Promise<OAuthSession | undefined> => {
  try {
    const file = await readCredentialsFile(oauthPath());
    return isSessionFile(file)
      ? { region: file.region, tokens: file.tokens, spaces: file.spaces }
      : undefined;
  } catch (error) {
    if (error instanceof FileSystemError && error.error) {
      throw new FileSystemError(
        error.errorId as ConstructorParameters<typeof FileSystemError>[0],
        "read",
        error.error,
        `Cannot read ${oauthPath()}. Make it readable for your user, or delete it to remove the OAuth login.`,
      );
    }
    throw error;
  }
};

/** Whether an OAuth login is stored. Never fails, so a PAT login can't break on `oauth.json`. */
export const hasOAuthSession = async (): Promise<boolean> =>
  Boolean(await readOAuthSession().catch(() => undefined));

/** Serializes reads and writes of `oauth.json` across CLI processes. */
export const withOAuthLock = <T>(operation: () => Promise<T>): Promise<T> =>
  withCredentialsLock(operation, oauthPath());

// Only safe inside `withOAuthLock`.
export const writeOAuthSession = (session: OAuthSession): Promise<void> =>
  writeCredentialsFile({ version: FILE_VERSION, ...session }, oauthPath());

/**
 * Hands the stored login to `beforeDelete`, then deletes it, in one lock, so a renewal in
 * another process can't replace the login in between.
 */
export const deleteOAuthSession = <T>(
  beforeDelete: (session: OAuthSession | undefined) => Promise<T>,
): Promise<T> =>
  withOAuthLock(async () => {
    const result = await beforeDelete(await readOAuthSession());
    await unlink(oauthPath()).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") {
        throw error;
      }
    });
    return result;
  });
