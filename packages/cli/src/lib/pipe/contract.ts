import type { Story } from "../../types";

/**
 * The shape of one line on the wire between two CLI commands.
 *
 * A line is a **complete story as the Management API returned it**, not a
 * reference to one. A consumer takes the fields it needs off the line and
 * re-fetches only what the line does not carry. No command consumes story
 * lines yet.
 *
 * Two consequences a consumer has to hold up:
 *
 * - **`content` is optional.** A producer run with `--skip-content` emits list
 *   metadata only; a consumer that needs content fetches it for the lines that
 *   lack it rather than failing the run.
 * - **A line is a snapshot.** Between the producer reading a story and the
 *   consumer writing it, the story can be edited or moved. `updated_at` rides
 *   along on every line and is the token to compare before an overwrite; a
 *   command that sends `force_update` on piped input is discarding a concurrent
 *   edit without a word.
 */
export type StoryLine = Story & {
  id: NonNullable<Story["id"]>;
  uuid: NonNullable<Story["uuid"]>;
  full_slug: NonNullable<Story["full_slug"]>;
  /** Sidecar keys, per {@link isSidecarKey}. */
  [sidecar: string]: unknown;
};

/**
 * The fields every line carries, whatever flags produced it.
 *
 * The floor exists so a consumer can be written against the format rather than
 * against one producer's flag combination: `id` addresses the story for a write,
 * `uuid` addresses it across spaces, and `full_slug` is what any report about it
 * has to say out loud.
 */
export const REQUIRED_STORY_LINE_FIELDS = ["id", "uuid", "full_slug"] as const;

/**
 * The prefix marking a key a producer added, which is not part of the story
 * object itself — `_ref_issues` from `--check-references` is the first of them.
 *
 * The convention is what lets producers annotate lines without every consumer
 * having to learn each annotation: unknown sidecar keys are ignored, and removed
 * before the story goes back to the API.
 */
export const SIDECAR_PREFIX = "_";

export const isSidecarKey = (key: string): boolean => key.startsWith(SIDECAR_PREFIX);

/**
 * A line a CRUD command (`webhooks list`, …) emits: the resource as the
 * Management API returned it, with each secret field replaced by a
 * `has_<field>` flag. A write finds the record by `id`, or, for a line
 * without one, by its unique name, such as a webhook's `name`. The name also
 * finds it in another space. A record without an `id`, such as a language,
 * is found by its key field, such as `code`.
 */
export type ResourceLine = Record<string, unknown>;

/**
 * The line a CRUD write (`create`, `update`, `delete`) emits per record it
 * handled. A record that failed gets a JSON error on stderr instead.
 */
export type ResultLine = {
  /**
   * `null` without a known ID: a dry-run create, or an `--if-not-exists` or
   * `--if-exists` skip of a record that has none. Absent for a record without
   * an `id`, which carries its key field instead, such as `code`.
   */
  id?: number | null;
  name?: unknown;
  /** Which kind of record, for commands that handle several: a plugin's type. */
  type?: string;
  action: "create" | "update" | "delete" | "install" | "uninstall" | "skip";
  _skipped?: true;
  _reason?: "exists" | "unchanged" | "not_found" | "deleted_with_folder" | "referenced";
  _dry_run?: true;
  /** What is left to do in the Storyblok UI before an installed plugin works. */
  _pending?: PendingStep[];
  _diff?: Diff;
  /** The key field, such as `code`, or other result fields, such as a story's `uuid` and `full_slug`. */
  [field: string]: unknown;
};

/**
 * `accept_terms`: the space hasn't accepted the plugin's terms.
 * `grant_access`: the plugin asks for access to the space when first opened.
 */
export type PendingStep = "accept_terms" | "grant_access";

/** How a diff shows a changed secret field: never by value. */
export const SECRET_CHANGED = "[changed]";

export type Diff = Record<string, { from: unknown; to: unknown } | typeof SECRET_CHANGED>;
