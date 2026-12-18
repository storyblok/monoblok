import type { CommandOptions } from "../../../types";
import type { BlokContent } from "../../stories/constants";

export interface MigrationsRunOptions extends CommandOptions {
  dryRun?: boolean;
  filter?: string;
  /**
   * The source space id to read migration files from.
   */
  from?: string;
  query?: string;
  startsWith?: string;
  publish?: "all" | "published" | "published-with-changes";
  /** A schema entry file to check the selected content migration against. */
  schema?: string;
  /** `false` when `--no-validate` skips checking content migrations against their snapshots. */
  validate: boolean;
  allowPendingReleases?: boolean;
  /** `all`, or a comma-separated list of the pending releases to migrate the content of too. */
  releases?: string;
}

export interface ReadMigrationFilesOptions {
  space: string;
  path: string;
  filter?: string;
}

export interface MigrationFile {
  name: string;
}

export interface MigrationResult {
  successful: SuccessfulMigration[];
  failed: FailedMigration[];
  skipped: SkippedMigration[];
}

export interface SuccessfulMigration {
  storyId: number;
  name: string | undefined;
  migrationNames: string[];
  content: BlokContent;
}

/** A story that couldn't be fetched, migrated, or updated during a migration run. */
export interface FailedStory {
  storyId: number;
  name: string | undefined;
  full_slug?: string;
  error: Error;
}

export interface FailedMigration extends FailedStory {
  migrationNames: string[];
  /** The migration file that failed, when a single one did. */
  migrationName?: string;
}

export interface SkippedMigration {
  storyId: number;
  name: string | undefined;
  migrationNames: string[];
  reason: string;
}

export const ERROR_CODES = {
  MIGRATION_APPLY_TO_STORY_ERROR: "MIGRATION_APPLY_TO_STORY_ERROR",
  MIGRATION_CREATE_STORIES_PIPELINE_ERROR: "MIGRATION_CREATE_STORIES_PIPELINE_ERROR",
  MIGRATION_FILE_NO_DEFAULT_EXPORT: "MIGRATION_FILE_NO_DEFAULT_EXPORT",
  MIGRATION_FILE_NOT_FOUND: "MIGRATION_FILE_NOT_FOUND",
  MIGRATION_LOAD_ERROR: "MIGRATION_LOAD_ERROR",
  MIGRATION_STORY_CONTENT_MISSING: "MIGRATION_STORY_CONTENT_MISSING",
  MIGRATION_STORY_FETCH_ERROR: "MIGRATION_STORY_FETCH_ERROR",
  MIGRATION_STORY_UPDATE_ERROR: "MIGRATION_STORY_UPDATE_ERROR",
  MIGRATION_STORY_UPDATE_NULL: "MIGRATION_STORY_UPDATE_NULL",
};
