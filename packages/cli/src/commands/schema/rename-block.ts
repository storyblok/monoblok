import { getMapiClient } from "../../api";
import type { ComponentUpdate } from "../../types";
import { CommandError, isRecord } from "../../utils";
import { delay } from "../../utils/fetch";

export type BlockRename = { from: string; to: string };

/** Quotes a path for pasting into a shell when it holds characters the shell would split or expand. */
export function shellQuote(path: string): string {
  return /^[\w./:@-]+$/.test(path) ? path : `'${path.replaceAll("'", `'\\''`)}'`;
}

/** The content migration that renames a block in the stories a space left on its old name. */
export type RenameRepair = {
  /** Describes the migration and the command that writes it. */
  migration: string;
  /** The command that runs it. */
  run: string;
  /** What else the author needs to know, as a sentence. */
  note?: string;
};

/**
 * The commands that rename `from` to `to` in stories with a content migration.
 * Without `schema`, the command names the entry file as a placeholder.
 */
export function renameRepair(
  { from, to }: BlockRename,
  { space, path, schema }: { space: string; path?: string; schema?: string },
): RenameRepair {
  const note = schema
    ? undefined
    : `The entry file is a schema that names the block ${to}, as before the push.`;
  const spaceAndPath = `--space ${space}${path ? ` --path ${shellQuote(path)}` : ""}`;
  return {
    migration: `a content migration that holds renameBlock({ block: '${from}', to: '${to}' }), written without a .before.ts snapshot (storyblok migrations generate ${to} --format typed --schema ${schema ? shellQuote(schema) : "<entry-file>"} --no-snapshot ${spaceAndPath})`,
    run: `storyblok migrations run ${spaceAndPath}`,
    ...(note && { note }),
  };
}

/** The number of stories that contain `block`. */
export async function countStoriesUsing(space: string, block: string): Promise<number> {
  const { response } = await getMapiClient().stories.list({
    path: { space_id: Number(space) },
    query: { contain_component: block, per_page: 1, story_only: true },
    throwOnError: true,
  });
  const total = Number(response.headers.get("total") ?? Number.NaN);
  if (!Number.isFinite(total)) {
    throw new TypeError(`The Management API returned no story count for ${block}.`);
  }
  return total;
}

/** How often to check on a rename the space runs in the background. */
const RENAME_POLL_INTERVAL_MS = 2_000;
/** How long to wait for the space to rename a block in its stories. */
export const RENAME_TIMEOUT_MS = 10 * 60_000;
/**
 * How long the number of stories using the old name may stay the same before
 * the rename counts as stalled. A background rename can take up to about
 * 30 seconds to start.
 */
export const RENAME_STALL_MS = 60_000;

/**
 * Whether the space refused the request because it is renaming a block or a
 * field in its stories in the background, which blocks every block update
 * until it finishes.
 */
function isRenameRunning(error: unknown): boolean {
  if (!isRecord(error) || !isRecord(error.response)) return false;
  const { status, data } = error.response;
  return (
    status === 422 &&
    isRecord(data) &&
    typeof data.error === "string" &&
    /running in the background/i.test(data.error)
  );
}

/**
 * Runs a block update, and runs it again while the space refuses it because
 * it renames a block or field in the background.
 */
export async function whileRenameRuns<T>(
  update: () => Promise<T>,
  block: string,
  retry = "Wait until it finishes, then run schema push again.",
): Promise<T> {
  const deadline = Date.now() + RENAME_TIMEOUT_MS;
  for (;;) {
    try {
      return await update();
    } catch (error) {
      if (!isRenameRunning(error)) throw error;
      if (Date.now() >= deadline) {
        throw new CommandError(
          `The space is still renaming a block or field in the background, so ${block} could not be updated. ${retry}`,
        );
      }
      await delay(RENAME_POLL_INTERVAL_MS);
    }
  }
}

/** Whether a request failed without an HTTP answer, such as on a timeout or a dropped connection. */
function gotNoAnswer(error: unknown): boolean {
  if (!isRecord(error) || !isRecord(error.response)) return true;
  const { status } = error.response;
  return typeof status !== "number" || status <= 0;
}

/**
 * Renames a block in place and has the space rename it in the stories,
 * folders, and other blocks that name it. The space renames the block in the
 * stories of a small space right away and in the background otherwise.
 */
export async function renameBlockInSpace(
  space: string,
  id: number,
  component: ComponentUpdate,
  { from, to }: BlockRename,
  /** What to do when the space doesn't rename the block; defaults to pushing again. */
  retry?: string,
): Promise<void> {
  const client = getMapiClient();
  const path = { space_id: Number(space) };
  try {
    await whileRenameRuns(
      () =>
        client.components.update(id, {
          path,
          body: { component },
          query: { update_content: true },
          throwOnError: true,
        }),
      from,
      retry,
    );
  } catch (error) {
    if (error instanceof CommandError || !gotNoAnswer(error)) throw error;
    // The space renames the block in the stories of a small space before it
    // answers, which can take longer than the client waits. It may still
    // have renamed the block.
    const name = await client.components.get(id, { path, throwOnError: true }).then(
      ({ data }) => data.component.name,
      () => undefined,
    );
    if (name === to) return;
    const state =
      name === undefined
        ? "the block could not be read back to check whether the space renamed it"
        : `the space still holds the block as ${name}`;
    throw new CommandError(
      `The request to rename ${from} to ${to} timed out or lost its connection, and ${state}. ${retry ?? "Run schema push again."}`,
    );
  }
}

/**
 * Waits until no story uses the name a block had before `rename`. Returns the
 * number of stories that still do when the space stopped renaming them, which
 * it does without telling when the rename fails.
 */
export async function waitUntilStoriesRenamed(
  space: string,
  { from, to }: BlockRename,
  {
    onWaiting,
    repair,
    retry = "Wait until it finishes, then run schema push again to push the rest of the schema before you run content migrations.",
  }: {
    onWaiting?: (stories: number) => void;
    /** The content migration that renames the block in stories the space leaves on its old name. */
    repair?: RenameRepair;
    /** What to do while the space goes on renaming; defaults to pushing the rest of the schema afterwards. */
    retry?: string;
  } = {},
): Promise<number> {
  const deadline = Date.now() + RENAME_TIMEOUT_MS;
  let stories = await countStoriesUsing(space, from);
  if (stories > 0) onWaiting?.(stories);
  let changedAt = Date.now();
  while (stories > 0) {
    if (Date.now() - changedAt >= RENAME_STALL_MS) return stories;
    if (Date.now() >= deadline) {
      throw new CommandError(
        `The space is still renaming ${from} to ${to} in the stories that use it. ${retry}${repair ? ` If stories still use ${from} once it stops, rename the block there with ${repair.migration}, and run it with ${repair.run}.${repair.note ? ` ${repair.note}` : ""} Its dry run (--dry-run) shows how many stories still use ${from}.` : ""}`,
      );
    }
    await delay(RENAME_POLL_INTERVAL_MS);
    const remaining = await countStoriesUsing(space, from);
    if (remaining < stories) changedAt = Date.now();
    stories = remaining;
  }
  return 0;
}
