import type { Component } from "../../../types";
import type {
  ChangesetEntry,
  DiffResult,
  LocalFolder,
  RemoteSchemaData,
  SchemaData,
} from "../types";
import { getMapiClient } from "../../../api";
import { CommandError, handleAPIError } from "../../../utils";
import { formatDiff } from "../format-diff";
import {
  toComponentCreate,
  toComponentUpdate,
  toDatasourceCreate,
  toDatasourceUpdate,
} from "../transform";
import { buildGroupPathByUuid, mapSchemaGroupLists } from "../folders";
import { collectTagNames, mapSchemaTagLists } from "../tags";
import { renameBlockInSpace, waitUntilStoriesRenamed, whileRenameRuns } from "./block-renames";
import type { BlockRename } from "./block-renames";

/** A resolved component group reference: its numeric id and server uuid. */
interface GroupRef {
  id: number;
  uuid: string;
}

/**
 * Resolves a local block's transient path-space group keys to server uuids and
 * strips the `folder` key. A `folder` string path becomes `component_group_uuid`
 * (the resolved group's uuid); `folder: null` clears it. Each field's group list
 * slug paths are mapped to uuids (unknown paths — e.g. already-uuid entries — are
 * left as-is). Blocks without a `folder` key are untouched. An unresolvable
 * `folder` path throws a {@link CommandError}: this is a defensive invariant,
 * since folder creation precedes this step and aborts the push on failure.
 */
function resolveGroupRefs(comp: Component, groupByPath: Map<string, GroupRef>): Component {
  const { folder, ...rest } = comp as Record<string, unknown>;
  const resolved: Record<string, unknown> = { ...rest };

  if (typeof folder === "string") {
    const group = groupByPath.get(folder);
    if (!group) {
      throw new CommandError(
        `Unknown folder path "${folder}" for component "${comp.name}": no matching component group exists. ` +
          `Folder creation runs before component push, so this indicates an internal inconsistency.`,
      );
    }
    resolved.component_group_uuid = group.uuid;
  } else if (folder === null) {
    resolved.component_group_uuid = null;
  }

  resolved.schema = mapSchemaGroupLists(
    resolved.schema,
    (path) => groupByPath.get(path)?.uuid ?? path,
  );

  return resolved as unknown as Component;
}

/**
 * Resolves a local block's tag references from names to the target space's tag
 * ids and strips the transient `tags` key. A `tags` list becomes
 * `internal_tag_ids`; each field's tag list names become ids. Entries that are
 * already ids pass through — the raw escape hatch is space-local by definition,
 * so there is nothing to resolve. Blocks with no tag reference are untouched. An
 * unresolvable name throws a {@link CommandError}: tag creation precedes this
 * step and aborts the push on failure, so it can only mean an internal
 * inconsistency.
 */
function resolveTagIds(comp: Component, tagIdByName: Map<string, number>): Component {
  const { tags, ...rest } = comp as Record<string, unknown>;
  const resolved: Record<string, unknown> = { ...rest };

  const toId = (name: string): number => {
    const id = tagIdByName.get(name);
    if (id === undefined) {
      throw new CommandError(
        `Unknown block tag "${name}" for component "${comp.name}": no matching tag exists. ` +
          `Tag creation runs before component push, so this indicates an internal inconsistency.`,
      );
    }
    return id;
  };

  if (Array.isArray(tags)) {
    resolved.internal_tag_ids = tags.map((tag) => (typeof tag === "string" ? toId(tag) : tag));
  }

  resolved.schema = mapSchemaTagLists(resolved.schema, (entry) =>
    typeof entry === "string" ? toId(entry) : entry,
  );

  return resolved as unknown as Component;
}

/** Builds a `slug path → { id, uuid }` map from the remote component groups. */
function buildGroupByPath(remote: RemoteSchemaData): Map<string, GroupRef> {
  const remoteFolders = [...remote.componentFolders.values()];
  const groupPathByUuid = buildGroupPathByUuid(remoteFolders);
  const groupByPath = new Map<string, GroupRef>();
  for (const folder of remoteFolders) {
    const segments = groupPathByUuid.get(folder.uuid);
    if (segments?.length) {
      groupByPath.set(segments.join("/"), { id: folder.id, uuid: folder.uuid });
    }
  }
  return groupByPath;
}

/** Formats diff results for `schema push` display using chalk colors. */
export function formatDiffOutput(result: DiffResult, options?: { delete?: boolean }): string {
  const willDelete = options?.delete ?? false;
  return formatDiff(result, {
    tags: {
      create: "create",
      update: "update",
      unchanged: "unchanged",
      stale: willDelete ? "delete" : "stale",
    },
    summary: {
      create: "to create",
      update: "to update",
      unchanged: "unchanged",
      stale: willDelete ? "to delete" : "stale",
    },
  });
}

/** Pushes local schema changes to the remote space. */
export async function executePush(
  spaceId: string,
  local: SchemaData,
  remote: RemoteSchemaData,
  diffResult: DiffResult,
  options: {
    delete: boolean;
    renames?: readonly BlockRename[];
    /** Called for each block the push created, updated, or deleted. */
    onComponentPushed?: (name: string) => void;
    /** Called when the push waits for the space to rename a block in `stories` stories. */
    onRenameWaiting?: (rename: BlockRename, stories: number) => void;
    /** Called as soon as the space stops renaming a block with `stories` stories still on its old name. */
    onRenameStalled?: (rename: BlockRename, stories: number) => void;
    /** Describes the content migration that renames a block in stories the space leaves on its old name. */
    renameRepairMigration?: (rename: BlockRename) => string;
  },
): Promise<{
  created: number;
  updated: number;
  deleted: number;
  createdTags: number;
}> {
  const client = getMapiClient();
  const spaceIdNum = Number(spaceId);
  let created = 0;
  let updated = 0;
  let deleted = 0;
  let createdTags = 0;

  // 1. Create missing folders (component groups) parent-first, building a
  //    `slug path → { id, uuid }` map from the remote groups plus the ones we
  //    create. Creation is sequential on purpose: a child needs its parent's id.
  const groupByPath = buildGroupByPath(remote);
  const foldersByPath = new Map<string, LocalFolder>(local.folders.map((f) => [f.path, f]));
  const folderCreates = diffResult.diffs
    .filter((d) => d.type === "folder" && d.action === "create")
    // Parent-first: shallower paths (fewer segments) are created before deeper ones.
    .sort((a, b) => a.name.split("/").length - b.name.split("/").length);
  for (const diff of folderCreates) {
    const localFolder = foldersByPath.get(diff.name);
    if (!localFolder) {
      continue;
    }
    const parent = localFolder.parentPath ? groupByPath.get(localFolder.parentPath) : undefined;
    let createdGroup: { id?: number | null; uuid?: string | null } | undefined;
    try {
      const res = await client.componentFolders.create({
        path: { space_id: spaceIdNum },
        body: { component_group: { name: localFolder.name, parent_id: parent?.id ?? null } },
        throwOnError: true,
      });
      createdGroup = res.data?.component_group;
    } catch (error) {
      // `handleAPIError` always throws, so the response check below only runs on success.
      handleAPIError("push_component_folder", error, `Failed to create folder ${localFolder.name}`);
    }
    // A 2xx with a body missing id/uuid would otherwise leave the group
    // unregistered while the push proceeds; fail loudly instead, since blocks
    // that reference this folder can no longer be resolved.
    if (createdGroup?.id == null || !createdGroup.uuid) {
      throw new CommandError(
        `Folder "${localFolder.name}" was created but the Management API response did not include an id and uuid; ` +
          `blocks that reference this folder cannot be resolved.`,
      );
    }
    groupByPath.set(localFolder.path, { id: createdGroup.id, uuid: createdGroup.uuid });
    created++;
  }

  // 1b. Create the block tags the blocks being pushed name but the space does
  //     not have yet, building a `name → id` map from the remote tags plus the
  //     ones we create. Tags are a dependency of the blocks that reference them
  //     rather than an entity of their own: they are never diffed, and `--delete`
  //     leaves them alone.
  const pushedComponentNames = new Set(
    diffResult.diffs
      .filter((d) => d.type === "component" && (d.action === "create" || d.action === "update"))
      .map((d) => d.name),
  );
  const tagIdByName = new Map<string, number>();
  for (const tag of remote.internalTags.values()) {
    if (tag.id !== undefined) {
      tagIdByName.set(tag.name, tag.id);
    }
  }
  const referencedTagNames = new Set(
    local.components
      .filter((comp) => pushedComponentNames.has(comp.name))
      .flatMap((comp) => collectTagNames(comp)),
  );
  for (const name of referencedTagNames) {
    if (tagIdByName.has(name)) {
      continue;
    }
    let createdTag: { id?: number | null } | undefined;
    try {
      const res = await client.internalTags.create({
        path: { space_id: spaceIdNum },
        body: { internal_tag: { name, object_type: "component" } },
        throwOnError: true,
      });
      createdTag = res.data?.internal_tag;
    } catch (error) {
      // `handleAPIError` always throws, so the response check below only runs on success.
      handleAPIError("push_component_internal_tag", error, `Failed to create block tag ${name}`);
    }
    // A 2xx with a body missing the id would otherwise leave the tag
    // unregistered while the push proceeds; fail loudly instead, since blocks
    // that reference it can no longer be resolved.
    if (createdTag?.id == null) {
      throw new CommandError(
        `Block tag "${name}" was created but the Management API response did not include an id; ` +
          `blocks that reference this tag cannot be resolved.`,
      );
    }
    tagIdByName.set(name, createdTag.id);
    createdTags++;
  }

  // 2. Upsert components. Each block's group membership is resolved from its
  //    transient `folder`/whitelist slug paths to server uuids just before the
  //    payload is built (`resolveGroupRefs`); the `folder` key never reaches the
  //    Management API. Blocks without a `folder` key stay unmanaged.
  const componentDiffs = diffResult.diffs.filter((d) => d.type === "component");
  // Resolve group refs synchronously up front so an unknown folder path surfaces
  // as a clear `CommandError` here, rather than being wrapped as a per-component
  // API error inside the settled-results loop below.
  const resolvedComponents = new Map<string, Component>();
  for (const diff of componentDiffs) {
    if (diff.action !== "create" && diff.action !== "update") {
      continue;
    }
    const localComp = local.components.find((c) => c.name === diff.name);
    if (localComp) {
      resolvedComponents.set(
        diff.name,
        resolveTagIds(resolveGroupRefs(localComp, groupByPath), tagIdByName),
      );
    }
  }
  const renames = options.renames ?? [];
  const renamedTo = new Set(renames.map((rename) => rename.to));
  const upsertDiffs = componentDiffs.filter((diff) => !renamedTo.has(diff.name));
  const componentResults = await Promise.allSettled(
    upsertDiffs.map(async (diff) => {
      const resolvedComp = resolvedComponents.get(diff.name);
      if (diff.action === "create" && resolvedComp) {
        await client.components.create({
          path: { space_id: spaceIdNum },
          body: { component: toComponentCreate(resolvedComp) },
          throwOnError: true,
        });
        return "created" as const;
      }
      if (diff.action === "update" && resolvedComp) {
        const existing = remote.components.get(diff.name);
        const id = existing?.id;
        if (id) {
          await whileRenameRuns(
            () =>
              client.components.update(id, {
                path: { space_id: spaceIdNum },
                body: { component: toComponentUpdate(resolvedComp) },
                throwOnError: true,
              }),
            diff.name,
          );
          return "updated" as const;
        }
      }
    }),
  );
  const componentPushed = (name: string) => options.onComponentPushed?.(name);
  // Report every block that landed before the first failure aborts the push.
  let firstFailure: { diff: (typeof upsertDiffs)[number]; reason: unknown } | undefined;
  for (let i = 0; i < componentResults.length; i++) {
    const result = componentResults[i];
    const diff = upsertDiffs[i];
    if (result.status === "rejected") {
      firstFailure ??= { diff, reason: result.reason };
      continue;
    }
    if (result.value === "created") {
      created++;
    } else if (result.value === "updated") {
      updated++;
    } else {
      continue;
    }
    componentPushed(diff.name);
  }
  if (firstFailure) {
    const { diff, reason } = firstFailure;
    if (reason instanceof CommandError) {
      throw reason;
    }
    const eventId = diff.action === "create" ? "push_component" : "update_component";
    handleAPIError(eventId, reason, `Failed to ${diff.action} component ${diff.name}`);
  }

  // 2b. Rename blocks one at a time, after the other updates: while the space
  //     renames a block in its stories in the background, it refuses every
  //     block update.
  for (const rename of renames) {
    const existing = remote.components.get(rename.to);
    const resolvedComp = resolvedComponents.get(rename.to);
    if (!existing?.id || !resolvedComp) {
      continue;
    }
    try {
      await renameBlockInSpace(spaceId, existing.id, toComponentUpdate(resolvedComp), rename);
    } catch (error) {
      if (error instanceof CommandError) {
        throw error;
      }
      handleAPIError(
        "update_component",
        error,
        `Failed to rename component ${rename.from} to ${rename.to}`,
      );
    }
    updated++;
    componentPushed(rename.to);
    try {
      const stories = await waitUntilStoriesRenamed(spaceId, rename, {
        onWaiting: (waitingFor) => options.onRenameWaiting?.(rename, waitingFor),
        repairMigration: options.renameRepairMigration?.(rename),
      });
      // Reported right away: a later step can still fail the push, and a rerun
      // no longer sees the rename that already landed.
      if (stories > 0) {
        options.onRenameStalled?.(rename, stories);
      }
    } catch (error) {
      if (error instanceof CommandError) {
        throw error;
      }
      handleAPIError(
        "pull_stories",
        error,
        `Failed to check whether the space renamed ${rename.from} to ${rename.to} in its stories`,
      );
    }
  }

  // 3. Upsert datasources
  const datasourceDiffs = diffResult.diffs.filter((d) => d.type === "datasource");
  const datasourceResults = await Promise.allSettled(
    datasourceDiffs.map(async (diff) => {
      const localDs = local.datasources.find((d) => d.name === diff.name);
      if (diff.action === "create" && localDs) {
        await client.datasources.create({
          path: { space_id: spaceIdNum },
          body: { datasource: toDatasourceCreate(localDs) },
          throwOnError: true,
        });
        return "created" as const;
      }
      if (diff.action === "update" && localDs) {
        const existing = remote.datasources.get(diff.name);
        if (existing?.id) {
          await client.datasources.update(existing.id, {
            path: { space_id: spaceIdNum },
            body: { datasource: toDatasourceUpdate(localDs, existing) },
            throwOnError: true,
          });
          return "updated" as const;
        }
      }
    }),
  );
  for (let i = 0; i < datasourceResults.length; i++) {
    const result = datasourceResults[i];
    const diff = datasourceDiffs[i];
    if (result.status === "fulfilled") {
      if (result.value === "created") {
        created++;
      } else if (result.value === "updated") {
        updated++;
      }
    } else {
      const eventId = diff.action === "create" ? "push_datasource" : "update_datasource";
      handleAPIError(eventId, result.reason, `Failed to ${diff.action} datasource ${diff.name}`);
    }
  }

  // 4. Delete stale entities if --delete flag is set.
  //
  // Deletes are attempted across all three entity types even if some fail; the
  // first failure is surfaced only after folders have been processed. This
  // matters because an undeletable stale component (e.g. the space's default
  // content type, which the API rejects with a 422) must not abort the push
  // before stale folders are cleaned up, or those groups are left orphaned.
  if (options.delete) {
    const deleteErrors: {
      action: "delete_component" | "delete_datasource" | "delete_component_folder";
      reason: unknown;
      message: string;
    }[] = [];

    // Delete stale components
    const staleComponents = diffResult.diffs.filter(
      (d) => d.type === "component" && d.action === "stale",
    );
    const deleteComponentResults = await Promise.allSettled(
      staleComponents.map(async (diff) => {
        const existing = remote.components.get(diff.name);
        if (existing?.id) {
          await client.components.delete(existing.id, {
            path: { space_id: spaceIdNum },
            throwOnError: true,
          });
          return true;
        }
      }),
    );
    for (let i = 0; i < deleteComponentResults.length; i++) {
      const result = deleteComponentResults[i];
      if (result.status === "fulfilled") {
        if (result.value) {
          deleted++;
          componentPushed(staleComponents[i].name);
        }
      } else {
        deleteErrors.push({
          action: "delete_component",
          reason: result.reason,
          message: `Failed to delete component ${staleComponents[i].name}`,
        });
      }
    }

    // Delete stale datasources
    const staleDatasources = diffResult.diffs.filter(
      (d) => d.type === "datasource" && d.action === "stale",
    );
    const deleteDatasourceResults = await Promise.allSettled(
      staleDatasources.map(async (diff) => {
        const existing = remote.datasources.get(diff.name);
        if (existing?.id) {
          await client.datasources.delete(existing.id, {
            path: { space_id: spaceIdNum },
            throwOnError: true,
          });
          return true;
        }
      }),
    );
    for (let i = 0; i < deleteDatasourceResults.length; i++) {
      const result = deleteDatasourceResults[i];
      if (result.status === "fulfilled") {
        if (result.value) {
          deleted++;
        }
      } else {
        deleteErrors.push({
          action: "delete_datasource",
          reason: result.reason,
          message: `Failed to delete datasource ${staleDatasources[i].name}`,
        });
      }
    }

    // Delete stale folders children-first (deeper slug paths before their
    // parents), after stale components so no block references a removed group.
    const staleFolders = diffResult.diffs
      .filter((d) => d.type === "folder" && d.action === "stale")
      .sort((a, b) => b.name.split("/").length - a.name.split("/").length);
    for (const diff of staleFolders) {
      const group = groupByPath.get(diff.name);
      if (!group) {
        // A stale diff means the group exists remotely, so its slug path should
        // resolve here (both derive from the same remote groups). If it somehow
        // doesn't, surface it as a delete error rather than silently leaving the
        // group in place after reporting it as "to delete".
        deleteErrors.push({
          action: "delete_component_folder",
          reason: new Error(`No component group resolved for stale folder path "${diff.name}".`),
          message: `Failed to delete folder ${diff.name}`,
        });
        continue;
      }
      try {
        await client.componentFolders.delete(group.id, {
          path: { space_id: spaceIdNum },
          throwOnError: true,
        });
        deleted++;
      } catch (error) {
        deleteErrors.push({
          action: "delete_component_folder",
          reason: error,
          message: `Failed to delete folder ${diff.name}`,
        });
      }
    }

    // Surface the first delete failure now that every stale entity has been
    // attempted. Additional failures are appended to the message so none are
    // silently swallowed.
    if (deleteErrors.length > 0) {
      const first = deleteErrors[0];
      const suffix =
        deleteErrors.length > 1 ? ` (and ${deleteErrors.length - 1} more delete error(s))` : "";
      handleAPIError(first.action, first.reason, `${first.message}${suffix}`);
    }
  }

  return { created, updated, deleted, createdTags };
}

/** Builds changeset entries from diff results for storage. */
export function buildChangesetEntries(
  diffResult: DiffResult,
  local: SchemaData,
  remote: RemoteSchemaData,
  options: { delete: boolean },
): ChangesetEntry[] {
  const changes: ChangesetEntry[] = [];

  // Map remote folders by slug path so folder diffs (whose `name` is the slug
  // path) can recover the pre-push remote group as their `before` snapshot.
  const remoteFolders = [...remote.componentFolders.values()];
  const folderPathByUuid = buildGroupPathByUuid(remoteFolders);
  const remoteFolderByPath = new Map<string, Record<string, unknown>>();
  for (const folder of remoteFolders) {
    const segments = folderPathByUuid.get(folder.uuid);
    if (segments?.length) {
      remoteFolderByPath.set(segments.join("/"), folder as unknown as Record<string, unknown>);
    }
  }

  for (const diff of diffResult.diffs) {
    if (diff.action === "unchanged") {
      continue;
    }
    if (diff.action === "stale" && !options.delete) {
      continue;
    }

    const action = diff.action === "stale" ? "delete" : diff.action;

    let remoteSrc: Record<string, unknown> | undefined;
    let localSrc: Record<string, unknown> | undefined;

    if (diff.type === "component") {
      remoteSrc = remote.components.get(diff.name);
      localSrc = local.components.find((c) => c.name === diff.name);
    } else if (diff.type === "datasource") {
      remoteSrc = remote.datasources.get(diff.name);
      localSrc = local.datasources.find((d) => d.name === diff.name);
    } else if (diff.type === "folder") {
      remoteSrc = remoteFolderByPath.get(diff.name);
      localSrc = local.folders.find((f) => f.path === diff.name) as unknown as
        | Record<string, unknown>
        | undefined;
    }

    changes.push({
      type: diff.type,
      name: diff.name,
      action,
      ...(remoteSrc && { before: { ...remoteSrc } }),
      ...(localSrc && { after: { ...localSrc } }),
    });
  }

  return changes;
}
