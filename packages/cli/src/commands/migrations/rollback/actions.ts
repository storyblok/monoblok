import { join } from "pathe";
import {
  appendToFile,
  fileExists,
  getComponentNameFromFilename,
  resolvePath,
} from "../../../utils/filesystem";
import type { ReleaseCoverage } from "@storyblok/schema";
import type { BlokContent } from "../../stories/constants";
import { readdir, readFile, rm } from "node:fs/promises";
import { CommandError } from "../../../utils";

export interface RollbackDataStory {
  storyId: number;
  name: string;
  content: BlokContent;
  published?: boolean;
  unpublished_changes?: boolean;
  /** The pending release whose version of the story this is; absent for the main version. */
  releaseId?: number;
}

export interface RollbackData {
  stories: RollbackDataStory[];
  /** The releases a run with `--releases` covered; absent in files of other runs. */
  releases?: ReleaseCoverage[];
}

/**
 * A release's version of a story keeps its story id out of `storyId`, so a
 * CLI that doesn't know release versions fails on the line instead of writing
 * the release's content to the story.
 */
type ReleaseLine = Omit<RollbackDataStory, "storyId" | "releaseId"> & {
  release: { id: number; storyId: number };
};

/** The line of a rollback file of a run with `--releases` that names what each release held. */
type ReleasesLine = { releases: ReleaseCoverage[] };
const RELEASES_LINE_START = '{"releases":';

function rollbackFilePath(
  space: string,
  path: string,
  migrationNames: string[],
  migrationTimestamp: number,
): string {
  const componentNames = migrationNames.map((n) => getComponentNameFromFilename(n));
  // Deduplicate component names and join the component names for final rollback name
  const rollbackName = [...new Set(componentNames)].join("~");
  return join(
    resolvePath(path, `migrations/${space}/rollbacks`),
    `${rollbackName}.${migrationTimestamp}.jsonl`,
  );
}

/**
 * Save the rollback data for a migration
 * @param options - Options for saving rollback data
 * @param options.space - The space ID
 * @param options.path - Base path for saving rollback data
 * @param options.story - Story with their original content
 * @param options.story.id - Story ID
 * @param options.story.name - Story name
 * @param options.story.content - Story content
 * @param options.story.published - Story publication status
 * @param options.story.unpublished_changes - Story unpublished changes status
 * @param options.story.release - The pending release whose version of the story this is
 * @param options.migrationTimestamp - The timestamp when the migration started
 * @param options.migrationNames - Names of the migration files being applied
 */
export async function saveRollbackData({
  space,
  path,
  story,
  migrationTimestamp,
  migrationNames,
}: {
  space: string;
  path: string;
  story: {
    id: number;
    name: string;
    content: BlokContent;
    published?: boolean;
    unpublished_changes?: boolean;
    release?: number;
  };
  migrationTimestamp: number;
  migrationNames: string[];
}): Promise<void> {
  const rollbackData: RollbackDataStory | ReleaseLine =
    story.release === undefined
      ? {
          storyId: story.id,
          name: story.name,
          content: story.content,
          published: story.published,
          unpublished_changes: story.unpublished_changes,
        }
      : {
          release: { id: story.release, storyId: story.id },
          name: story.name,
          content: story.content,
        };

  await appendToFile(
    rollbackFilePath(space, path, migrationNames, migrationTimestamp),
    JSON.stringify(rollbackData),
  );
}

/** Records the releases a run with `--releases` covered in its rollback file. */
export async function saveRollbackReleases({
  space,
  path,
  migrationTimestamp,
  migrationNames,
  releases,
}: {
  space: string;
  path: string;
  migrationTimestamp: number;
  migrationNames: string[];
  releases: ReleaseCoverage[];
}): Promise<void> {
  await appendToFile(
    rollbackFilePath(space, path, migrationNames, migrationTimestamp),
    JSON.stringify({ releases } satisfies ReleasesLine),
  );
}

/** Removes the rollback file of a run that changed no story, which would only list releases. */
export async function removeRollbackFileWithoutStories({
  space,
  path,
  migrationTimestamp,
  migrationNames,
}: {
  space: string;
  path: string;
  migrationTimestamp: number;
  migrationNames: string[];
}): Promise<void> {
  const file = rollbackFilePath(space, path, migrationNames, migrationTimestamp);
  if (!(await fileExists(file))) return;
  const lines = (await readFile(file, "utf-8")).split("\n").filter(Boolean);
  if (lines.every((line) => line.startsWith(RELEASES_LINE_START))) await rm(file);
}

type RollbackLine = RollbackDataStory | ReleaseLine | ReleasesLine;

function isReleasesLine(line: RollbackLine): line is ReleasesLine {
  return "releases" in line;
}

/**
 * Read rollback data from a file
 * @param options - Options for reading rollback data
 * @param options.space - The space ID
 * @param options.path - Base path for rollback files
 * @param options.migrationFile - Name of the migration file to rollback
 * @returns The rollback data containing stories to restore
 */
export async function readRollbackFile({
  space,
  path,
  migrationFile,
}: {
  space: string;
  path: string;
  migrationFile: string;
}): Promise<RollbackData> {
  try {
    const resolvedPath = resolvePath(path, `migrations/${space}/rollbacks`);
    const rollbackFilePath = join(resolvedPath, migrationFile);

    // Read the rollback file
    const filePath = rollbackFilePath.endsWith(".jsonl")
      ? rollbackFilePath
      : `${rollbackFilePath}.jsonl`;

    const lines = (await readFile(filePath, "utf-8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((x): RollbackLine => JSON.parse(x));
    const stories = lines.flatMap((line): RollbackDataStory[] => {
      if (isReleasesLine(line)) return [];
      if (!("release" in line)) return [line];
      const { release, ...rest } = line;
      return [{ ...rest, storyId: release.storyId, releaseId: release.id }];
    });
    const releases = lines.find(isReleasesLine)?.releases;
    return releases ? { stories, releases } : { stories };
  } catch (error) {
    throw new CommandError(`Failed to read rollback file: ${(error as Error).message}`);
  }
}

const ROLLBACK_FILE_EXTENSION = ".jsonl";

function rollbacksDirectory(space: string, path: string | undefined): string {
  return resolvePath(path, `migrations/${space}/rollbacks`);
}

/** Whether `name` names a rollback file of migration functions, with or without its extension. */
export async function isRollbackFile({
  space,
  path,
  name,
}: {
  space: string;
  path: string | undefined;
  name: string;
}): Promise<boolean> {
  const file = name.endsWith(ROLLBACK_FILE_EXTENSION) ? name : `${name}${ROLLBACK_FILE_EXTENSION}`;
  return fileExists(join(rollbacksDirectory(space, path), file));
}

export interface RollbackFile {
  /** The file name without its extension, as `rollback` takes it. */
  name: string;
  createdAt: Date;
  stories: number;
}

/** The rollback files that runs of migration functions wrote for a space, oldest first. */
export async function listRollbackFiles({
  space,
  path,
}: {
  space: string;
  path: string | undefined;
}): Promise<RollbackFile[]> {
  const directory = rollbacksDirectory(space, path);
  const files = (await readdir(directory).catch((): string[] => [])).filter((file) =>
    file.endsWith(ROLLBACK_FILE_EXTENSION),
  );
  const rollbackFiles = await Promise.all(
    files.map(async (file) => {
      const name = file.slice(0, -ROLLBACK_FILE_EXTENSION.length);
      const timestamp = Number(name.split(".").pop());
      // Files renamed by hand lose the timestamp the run wrote; they sort first.
      const lines = (await readFile(join(directory, file), "utf-8"))
        .split("\n")
        .filter((line) => line && !line.startsWith(RELEASES_LINE_START));
      return {
        name,
        createdAt: new Date(Number.isFinite(timestamp) ? timestamp : 0),
        stories: lines.length,
      };
    }),
  );
  return rollbackFiles.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}
