import { readdir } from "node:fs/promises";
import { importModule, resolvePath } from "../../../utils/filesystem";
import { FileSystemError, toError } from "../../../utils/error";
import { isRecord } from "../../../utils";
import { join } from "pathe";
import { ERROR_CODES, type MigrationFile, type ReadMigrationFilesOptions } from "./constants";
import { migrationFilterMatches, migrationTargetsComponent } from "../migration-filename";
import type { BlokContent } from "../../stories/constants";
import { getUI } from "../../../lib/ui";
import { getLogger } from "../../../lib/logger/logger";

export async function readMigrationFiles(
  options: ReadMigrationFilesOptions,
): Promise<MigrationFile[]> {
  const { space, path, filter } = options;
  const resolvedPath = resolvePath(path, `migrations/${space}`);

  try {
    const dirFiles = await readdir(resolvedPath);
    const migrationFiles: MigrationFile[] = [];

    if (dirFiles.length > 0) {
      for (const file of dirFiles) {
        if (!file.endsWith(".js")) {
          continue;
        }

        // Apply glob filter if provided
        if (filter && !migrationFilterMatches(file, filter)) {
          continue;
        }

        migrationFiles.push({
          name: file,
        });
      }
    }

    return migrationFiles;
  } catch (error) {
    const message = `No directory found for space "${space}". Please make sure you have generated migrations first by running:\n\n  storyblok migrations generate YOUR_COMPONENT_NAME --space ${space}`;
    throw new FileSystemError("file_not_found", "read", error as Error, message);
  }
}

/**
 * Loads a migration function from a file using dynamic import
 * @param fileName - The name of the migration file
 * @param space - The space ID
 * @param basePath - The base path for migrations
 * @returns The migration function or null if loading failed
 */
export async function getMigrationFunction(
  fileName: string,
  space: string,
  basePath: string,
): Promise<((block: any) => any) | null> {
  try {
    const resolvedPath = resolvePath(basePath, `migrations/${space}`);
    const filePath = join(resolvedPath, fileName);
    const migrationModule = await importModule(filePath);

    // Get the default export which should be the migration function
    if (typeof migrationModule.default === "function") {
      return migrationModule.default;
    }

    const contentMigration =
      isRecord(migrationModule.default) && Array.isArray(migrationModule.default.ops);
    getUI().error(
      contentMigration
        ? `Migration file "${fileName}" is a content migration, but content migrations are named "<number>-<name>", for example "0001-${fileName}". Rename it so "storyblok migrations run" applies it.`
        : `Migration file "${fileName}" does not export a default function.`,
    );
    getLogger().error("Migration file does not export a default function", {
      fileName,
      errorCode: ERROR_CODES.MIGRATION_FILE_NO_DEFAULT_EXPORT,
    });
    return null;
  } catch (maybeError) {
    const error = toError(maybeError);
    getUI().error(`Error loading migration function from "${fileName}": ${error.message}`);
    getLogger().error("Couldn't load migration function", {
      fileName,
      error,
      errorCode: ERROR_CODES.MIGRATION_LOAD_ERROR,
    });
    return null;
  }
}

/**
 * Recursively applies a migration function to all blocks in a content object that match the target component
 * @param content - The content object to process
 * @param migrationFunction - The migration function to apply
 * @param migrationFilename - The migration file name, which identifies the component it targets
 * @returns Whether any blocks were modified
 */
export function applyMigrationToAllBlocks(
  content: BlokContent,
  migrationFunction: (block: BlokContent) => BlokContent,
  migrationFilename: string,
): boolean {
  let processed = false;

  if (!content || typeof content !== "object") {
    return processed;
  }

  if (migrationTargetsComponent(migrationFilename, content.component)) {
    const migratedContent: unknown = migrationFunction({ ...content });
    // A function that returns nothing for a block leaves it as it is.
    if (isRecord(migratedContent)) {
      // Rewritten in the returned order: a field renamed in place keeps its position.
      for (const key of Object.keys(content)) delete content[key];
      Object.assign(content, migratedContent);
    }
    processed = true;
  }

  for (const key of Object.keys(content)) {
    // Recursively process all properties that might contain nested blocks
    // Process arrays (might contain blocks)
    if (Array.isArray(content[key])) {
      for (const value of content[key]) {
        if (value && typeof value === "object" && "_uid" in value && "component" in value) {
          const blockProcessed = applyMigrationToAllBlocks(
            value as BlokContent,
            migrationFunction,
            migrationFilename,
          );
          processed = processed || blockProcessed;
        }
      }
    }
    // Process nested objects (might be blocks)
    else if (
      content[key] &&
      typeof content[key] === "object" &&
      "_uid" in (content[key] as object) &&
      "component" in (content[key] as object)
    ) {
      const blockProcessed = applyMigrationToAllBlocks(
        content[key] as unknown as BlokContent,
        migrationFunction,
        migrationFilename,
      );
      processed = processed || blockProcessed;
    }
  }

  return processed;
}
