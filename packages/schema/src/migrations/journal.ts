/**
 * Where a run's record lives. Undo replays the patches a run recorded, so they
 * need somewhere durable to sit.
 *
 * One interface, two kinds of record. A ledger entry is small, one per run, and
 * is what a listing prints. The inverse patches are proportional to the content
 * touched and are read only during an undo. They are separate methods rather
 * than separate interfaces because they share an id and a lifecycle: a run
 * writes both or neither, and splitting them would let a caller store one
 * without the other.
 *
 * No locking: two runs against the same space at the same time each record
 * their own entry, and neither is aware of the other.
 */
import type { BlockPatch } from "./patch";

/** Journal id for a run. Sorts chronologically, so a listing orders runs without reading them. */
export function runId(migration: string, at = new Date()): string {
  return `${at.toISOString().replace(/[:.]/g, "-")}-${migration}`;
}

export interface MigrationRun {
  /** The journal's own id for this run, not the migration's identity. */
  id: string;
  space: string;
  /** Filename-derived migration id, so a repeat run against a space is visible. */
  migration: string;
  title?: string;
  appliedAt: string;
  /**
   * Stories the run changed. A story changed in its main version and in a
   * release counts once for each.
   */
  stories: number;
  /** Blocks the run patched, across all stories. */
  blocks: number;
  /** When an undo restored every story the run changed; absent while any change is still in place. */
  undoneAt?: string;
  /** When an undo last restored some of the run's changes but left others in place. */
  partlyUndoneAt?: string;
  /**
   * Set on the record written before the first story, and cleared once the
   * writes are done. Still set when the run stopped partway, so its counts are
   * what it planned rather than what landed.
   */
  interrupted?: boolean;
  /**
   * Set when the run left stories it matched unmigrated, such as when it ran on
   * a subset of the stories, so the migration still needs a run on every story.
   */
  partial?: boolean;
  /**
   * The pending releases whose content the run migrated besides the main
   * content, whether or not it changed stories in them.
   */
  releases?: ReleaseCoverage[];
}

/** A pending release a run migrated, and the stories it held then. */
export interface ReleaseCoverage {
  id: number;
  /** The stories in the run's scope the release held, whether or not the run changed them. */
  stories: number[];
}

/** A story's publish state as the run found it, before writing. */
export interface PublishState {
  published: boolean;
  unpublishedChanges: boolean;
}

/** The bulk half of a record: one story's inverse patches. */
export interface StoryInverse {
  story: number;
  /** The pending release whose version of the story the patches restore; absent for the main version. */
  release?: number;
  patches: BlockPatch[];
  before: PublishState;
  /** The run published its write, so undoing it has to republish to restore the live version. */
  publishedByRun: boolean;
  /**
   * An undo restored the draft but failed to publish it, so the live version
   * still holds the run's content. A later undo publishes the draft while the
   * story still holds exactly this content.
   */
  pendingRepublish?: { draft: unknown };
}

/** Tells the versions of a story apart: its main version and the version each release holds. */
export function storyVersionKey(entry: { story: number; release?: number }): string {
  return entry.release === undefined ? String(entry.story) : `${entry.story}@${entry.release}`;
}

export interface Journal {
  /**
   * Writes both halves. Implementations write the patches before the entry: an
   * orphaned patch object is inert, whereas an entry pointing at patches that
   * were never stored is an undo that fails when it is needed. Recording a run
   * id again replaces both halves, so a caller can record a run before writing
   * and narrow it to the writes that landed afterwards.
   */
  record(run: MigrationRun, inverse: StoryInverse[]): Promise<void>;
  /** Deletes both halves; an unknown id is a no-op. */
  remove(id: string): Promise<void>;
  /** Metadata only — a listing must not have to pull patch bodies to print a table. */
  list(space: string): Promise<MigrationRun[]>;
  read(id: string): Promise<MigrationRun | undefined>;
  readInverse(id: string): Promise<StoryInverse[]>;
}
