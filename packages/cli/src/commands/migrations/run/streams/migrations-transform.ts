import { Transform } from "node:stream";
import type { BlokContent } from "../../../stories/constants";
import type { StoryInRelease } from "./stories-stream";
import {
  ERROR_CODES,
  type FailedMigration,
  type MigrationFile,
  type SkippedMigration,
  type SuccessfulMigration,
} from "../constants";
import { applyMigrationToAllBlocks, getMigrationFunction } from "../actions";
import { migrationTargetsComponent } from "../../migration-filename";
import { hash } from "ohash";
import { saveRollbackData } from "../../rollback/actions";
import { plural } from "../../content-migrations";
import { getLogger } from "../../../../lib/logger/logger";
import { toError } from "../../../../utils/error";

export interface MigrationStreamOptions {
  migrationFiles: MigrationFile[];
  space: string;
  /** Space id to read migration files from. Defaults to `space` when not set. */
  sourceSpace: string;
  path: string;
  componentName?: string;
  /** A dry run writes no rollback file, since it changes no story. */
  dryRun?: boolean;
  /** When the run started, which names its rollback file, so every pipeline of a run shares one. */
  timestamp?: number;
  onProgress: (current: number) => void;
  onTotal: (total: number) => void;
  onError?: (failed: FailedMigration) => void;
}

export interface MigrationStreamResult {
  successful: SuccessfulMigration[];
  failed: FailedMigration[];
  skipped: SkippedMigration[];
  totalProcessed: number;
}

/**
 * Transform stream that processes stories and applies migrations to them
 * Outputs successful migration results for further processing by update streams
 */
export class MigrationStream extends Transform {
  private timestamp: number;
  private results: MigrationStreamResult;
  private migrationFunctions: Map<string, ((block: any) => any) | null> = new Map();
  private totalProcessed: number = 0;

  constructor(private options: MigrationStreamOptions) {
    super({
      objectMode: true,
    });

    this.timestamp = options.timestamp ?? Date.now();
    this.results = {
      successful: [],
      failed: [],
      skipped: [],
      totalProcessed: 0,
    };
  }

  async _transform(
    chunk: StoryInRelease,
    _encoding: string,
    callback: (error?: Error | null, data?: any) => void,
  ) {
    try {
      const results = await this.processStory(chunk);

      this.results.totalProcessed++;
      this.options.onProgress?.(this.results.totalProcessed);

      // Output successful migration results for further processing
      if (results.length > 0) {
        this.totalProcessed += results.length;
        this.options.onTotal?.(this.totalProcessed);
        for (const result of results) {
          this.push(result);
        }
      }

      callback();
    } catch (error) {
      callback(error as Error);
    }
  }

  private async getOrLoadMigrationFunction(migrationFile: MigrationFile) {
    if (this.migrationFunctions.has(migrationFile.name)) {
      return this.migrationFunctions.get(migrationFile.name);
    }

    const migrationFunction = await getMigrationFunction(
      migrationFile.name,
      this.options.sourceSpace,
      this.options.path,
    );
    this.migrationFunctions.set(migrationFile.name, migrationFunction);

    return migrationFunction;
  }

  private recordFailure(failed: FailedMigration): void {
    this.results.failed.push(failed);
    this.options.onError?.(failed);
  }

  private async processStory(story: StoryInRelease): Promise<
    Array<{
      storyId: number;
      name: string | undefined;
      full_slug?: string;
      content: BlokContent;
      published?: boolean;
      unpublished_changes?: boolean;
      release?: number;
    }>
  > {
    // Filter migrations based on component name if provided
    const relevantMigrations = this.options.componentName
      ? this.options.migrationFiles.filter((file) =>
          migrationTargetsComponent(file.name, this.options.componentName),
        )
      : this.options.migrationFiles;

    if (!story.content) {
      this.recordFailure({
        storyId: story.id,
        name: story.name,
        full_slug: story.full_slug,
        migrationNames: relevantMigrations.map((m) => m.name),
        error: new Error("Story content is missing"),
      });
      getLogger().error("Failed to process story: Content is missing", {
        storyId: story.id,
        storyName: story.name,
        errorCode: ERROR_CODES.MIGRATION_STORY_CONTENT_MISSING,
      });
      return [];
    }

    const successfulResults: Array<{
      storyId: number;
      name: string | undefined;
      full_slug?: string;
      content: BlokContent;
      published?: boolean;
      unpublished_changes?: boolean;
      release?: number;
    }> = [];

    // Process each relevant migration
    const result = await this.applyMigrationsToStory(story, relevantMigrations);
    if (result) {
      successfulResults.push(result);
    }

    return successfulResults;
  }

  private async applyMigrationsToStory(
    story: StoryInRelease,
    migrationFiles: MigrationFile[],
  ): Promise<{
    storyId: number;
    name: string | undefined;
    full_slug?: string;
    content: BlokContent;
    published?: boolean;
    unpublished_changes?: boolean;
    release?: number;
  } | null> {
    const migrationNames = migrationFiles.map((f) => f.name);
    let migrationName: string | undefined;

    try {
      const storyContent = structuredClone(story.content) as BlokContent;
      const originalContentHash = hash(storyContent);

      let processed = false;
      for (const migrationFile of migrationFiles) {
        migrationName = migrationFile.name;
        const migrationFunction = await this.getOrLoadMigrationFunction(migrationFile);
        if (!migrationFunction) {
          const error = new Error(
            `Failed to load migration function from file "${migrationFile.name}"`,
          );
          this.recordFailure({
            storyId: story.id,
            name: story.name,
            full_slug: story.full_slug,
            migrationNames,
            error,
          });
          getLogger().error(error.message, {
            storyId: story.id,
            storyName: story.name,
            errorCode: ERROR_CODES.MIGRATION_FILE_NOT_FOUND,
          });
          return null;
        }

        // The file name is the single source of truth for what a migration
        // targets; `--component` only narrows which files are applied.
        const migrationProcessed = applyMigrationToAllBlocks(
          storyContent,
          migrationFunction,
          migrationFile.name,
        );
        processed = processed || migrationProcessed;
      }
      // Whatever fails from here on isn't the fault of a migration file.
      migrationName = undefined;

      const newContentHash = hash(storyContent);
      const contentChanged = originalContentHash !== newContentHash;

      if (processed && contentChanged) {
        if (!this.options.dryRun) {
          await saveRollbackData({
            space: this.options.space,
            path: this.options.path,
            story: {
              id: story.id,
              name: story.name || "",
              content: story.content as BlokContent,
              published: story.published ?? undefined,
              unpublished_changes: story.unpublished_changes ?? undefined,
              release: story.release,
            },
            migrationTimestamp: this.timestamp,
            migrationNames,
          });
        }

        this.results.successful.push({
          storyId: story.id,
          name: story.name,
          migrationNames,
          content: storyContent,
        });
        getLogger().info("Applied migration", { storyId: story.id, migrationNames });

        return {
          storyId: story.id,
          name: story.name,
          full_slug: story.full_slug,
          content: storyContent,
          published: story.published ?? undefined,
          unpublished_changes: story.unpublished_changes ?? undefined,
          release: story.release,
        };
      } else if (processed && !contentChanged) {
        this.results.skipped.push({
          storyId: story.id,
          name: story.name,
          migrationNames,
          reason: "No changes detected after migration",
        });
        getLogger().info("Skipped migration: No changes detected", {
          storyId: story.id,
          migrationNames,
        });
        return null;
      } else {
        const reason = migrationFiles
          .map((migrationFile) => `No matching components found for ${migrationFile.name}`)
          .join("\n");

        this.results.skipped.push({
          storyId: story.id,
          name: story.name,
          migrationNames,
          reason,
        });
        getLogger().info(`Skipped migration: ${reason}`, { storyId: story.id, migrationNames });
        return null;
      }
    } catch (maybeError) {
      const error = toError(maybeError);
      this.recordFailure({
        storyId: story.id,
        name: story.name,
        full_slug: story.full_slug,
        migrationNames,
        migrationName,
        error,
      });
      getLogger().error(error.message, {
        storyId: story.id,
        storyName: story.name,
        migrationNames,
        migrationName,
        error,
        errorCode: ERROR_CODES.MIGRATION_APPLY_TO_STORY_ERROR,
      });
      return null;
    }
  }

  _flush(callback: (error?: Error | null) => void) {
    callback();
  }

  /**
   * Get the migration results
   */
  getResults(): MigrationStreamResult {
    return this.results;
  }

  /**
   * Get a summary of the migration results
   */
  getSummary(): string {
    const { successful, failed, skipped } = this.results;

    const successfulStoryIds = new Set(successful.map((result) => result.storyId));

    const migrated = this.options.dryRun ? "would be migrated" : "migrated";
    let summary = `Migration Results: ${plural(successfulStoryIds.size, "story", "stories")} ${migrated}, ${plural(skipped.length, "story", "stories")} skipped`;

    if (skipped.length > 0) {
      const skippedByReason = skipped.reduce(
        (acc, item) => {
          if (!acc[item.reason]) {
            acc[item.reason] = 0;
          }
          acc[item.reason]++;
          return acc;
        },
        {} as Record<string, number>,
      );
      const skippedReasons = Object.entries(skippedByReason)
        .map(([reason, count]) => `${reason}: ${count}`)
        .join(", ");

      summary += ` (${skippedReasons})`;
    }

    if (failed.length > 0) {
      const failedStoryIds = new Set(failed.map((result) => result.storyId));
      summary += `, ${plural(failedStoryIds.size, "story", "stories")} failed`;
    }

    summary += `.`;
    return summary;
  }
}
