import { join } from "pathe";
import { FileSystemError } from "./utils";
import { credentialsPath, readCredentialsFile, updateCredentialsFile } from "./credentials-file";
import { getStoryblokGlobalPath } from "./utils/filesystem";
import type { StoryblokCredentials } from "./types";

const isPatEntry = (entry: unknown): entry is StoryblokCredentials =>
  typeof entry === "object" &&
  entry !== null &&
  "login" in entry &&
  typeof entry.login === "string" &&
  "password" in entry &&
  typeof entry.password === "string";

/**
 * Reads the personal access token entries of the credentials file, keyed by machine name.
 * OAuth sessions live in their own file (see `oauthPath`). Returns null when none is stored.
 */
export const getCredentials = async (
  filePath = credentialsPath(),
): Promise<Record<string, StoryblokCredentials> | null> => {
  const entries = Object.entries(await readCredentialsFile(filePath)).filter(
    (entry): entry is [string, StoryblokCredentials] => isPatEntry(entry[1]),
  );
  return entries.length === 0 ? null : Object.fromEntries(entries);
};

export const addCredentials = async ({
  filePath = credentialsPath(),
  machineName,
  login,
  password,
  region,
}: Record<string, string>) => {
  try {
    await updateCredentialsFile(
      (credentials) => ({
        ...credentials,
        [machineName]: { login, password, region },
      }),
      filePath,
    );
  } catch (error) {
    throw new FileSystemError(
      "invalid_argument",
      "write",
      error as NodeJS.ErrnoException,
      `Error adding/updating entry for machine ${machineName} in credentials.json file`,
    );
  }
};

// Clears the PAT machine entries. OAuth sessions live in their own file, so logging out of
// a PAT session no longer has to preserve anything here.
export const removeAllCredentials = async (filepath: string = getStoryblokGlobalPath()) => {
  await updateCredentialsFile(() => ({}), join(filepath, "credentials.json"));
};
