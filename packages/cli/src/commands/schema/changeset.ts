import { mkdir, writeFile } from "node:fs/promises";
import { join } from "pathe";

import type { ChangesetData } from "./types";
import { fileTimestamp } from "./utils";

/** Changeset directory, relative to the base storage directory. */
export const CHANGESETS_DIR = "schema/changesets";

/** Ensures a directory exists, creating it recursively if needed. */
async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
}

/**
 * Saves a changeset recording what was pushed and the full pre-push remote state for rollback.
 * Never overwrites a changeset saved earlier in the same second. Returns the written file path.
 */
export async function saveChangeset(basePath: string, data: ChangesetData): Promise<string> {
  const dir = join(basePath, CHANGESETS_DIR);
  await ensureDir(dir);
  const content = serializeChangeset(data);
  const stem = fileTimestamp(data.timestamp);
  // `_` sorts after `.`, so a same-second changeset lists as the newer one.
  for (let copy = 1; ; copy++) {
    const filePath = join(dir, copy === 1 ? `${stem}.json` : `${stem}_${copy}.json`);
    try {
      await writeFile(filePath, content, { encoding: "utf-8", flag: "wx" });
      return filePath;
    } catch (error) {
      if (!isFileExistsError(error)) {
        throw error;
      }
    }
  }
}

/** Replaces the changeset at `filePath`, which `saveChangeset` returned. */
export async function updateChangeset(filePath: string, data: ChangesetData): Promise<void> {
  await writeFile(filePath, serializeChangeset(data), "utf-8");
}

function serializeChangeset(data: ChangesetData): string {
  return JSON.stringify(data, null, 2);
}

function isFileExistsError(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EEXIST";
}
