import { join } from "pathe";
import { directories } from "../../constants";
import { getMapiClient } from "../../api";
import { APIError, handleAPIError } from "../../utils/error/api-error";
import { isEndpointRefusedToCredential } from "../../utils/error/credential-hint";
import { toError } from "../../utils/error/error";
import { resolveCommandPath } from "../../utils/filesystem";
import { getUI } from "../../lib/ui";
import type { SharedAssetFolder } from "./types";

/**
 * Identifies the destination/source of an asset operation: the active space's
 * own asset library, or one of the org's shared libraries.
 */
export type Scope =
  // `spaceId` is the local source/destination directory segment (e.g. a space
  // ID or a staging dir name like `qa-seed`), not necessarily a numeric ID.
  { kind: "space"; spaceId: string } | { kind: "library"; libraryId: number };

export interface Library {
  id: number;
  name: string;
  uuid: string;
  accessLevel: "read" | "write";
}

/**
 * Resolves the on-disk base dir for a scope:
 * `.storyblok/assets/<space_id>/` or `.storyblok/assets/shared/<library_id>/`.
 */
export function resolveScopeBaseDir(scope: Scope, basePath: string | undefined): string {
  const segment =
    scope.kind === "space"
      ? String(scope.spaceId)
      : join("shared", libraryDirSegment(scope.libraryId));
  return resolveCommandPath(directories.assets, segment, basePath);
}

/**
 * A library ID arrives from the API, where it is typed but not validated, so it
 * is confirmed to be an integer before it becomes a directory segment. Checked
 * on the raw value: coercing first would accept `""` and `null` as `0` and send
 * every library's assets to the same directory.
 */
export function isLibraryId(libraryId: unknown): libraryId is number {
  return Number.isInteger(libraryId) && (libraryId as number) >= 0;
}

function libraryDirSegment(libraryId: number): string {
  if (!isLibraryId(libraryId)) {
    throw new Error(`Unexpected shared library ID: ${String(libraryId)}`);
  }
  return String(libraryId);
}

/**
 * Lists the top-level shared libraries the active space can access, with the
 * space's own access level. A "library" is a shared asset folder with
 * `parent_id === null`. Libraries the space cannot access are not returned.
 */
export async function listLibraries(spaceId: string): Promise<Library[]> {
  try {
    const { data } = await getMapiClient().sharedAssetFolders.list({
      path: { space_id: Number(spaceId) },
      throwOnError: true,
    });
    const folders: SharedAssetFolder[] = data?.shared_asset_folders ?? [];
    return folders
      .filter((folder) => folder.parent_id === null || folder.parent_id === undefined)
      .map((folder) => ({
        id: folder.id,
        name: folder.name,
        uuid: folder.uuid,
        accessLevel:
          folder.asset_folder_access?.find((access) => access.space_id === Number(spaceId))
            ?.access_level ?? "read",
      }));
  } catch (maybeError) {
    handleAPIError("list_shared_asset_folders", toError(maybeError));
  }
}

export const listReadableLibraries = (spaceId: string): Promise<Library[]> =>
  listLibraries(spaceId);

export const listWritableLibraries = async (spaceId: string): Promise<Library[]> =>
  (await listLibraries(spaceId)).filter((library) => library.accessLevel === "write");

/** A 403 that refuses the credential library discovery outright, unlike a space restriction. */
export function isLibraryDiscoveryRefused(error: unknown): error is APIError {
  return (
    error instanceof APIError &&
    error.code === 403 &&
    isEndpointRefusedToCredential(error.serverError)
  );
}

/**
 * Library discovery needs `asset_folders:read`, so a credential missing it gets the
 * credential remedy for that permission.
 */
export function warnLibrariesUnavailable(error: APIError, consequence: string): void {
  const remedy =
    error.errorId === "insufficient_scope"
      ? error.message
      : "This login cannot list shared libraries.";
  getUI().warn(`Shared libraries are unavailable, so ${consequence}. ${remedy}`);
}

/**
 * Library discovery that tolerates a credential which cannot reach the endpoint at all.
 * Returns `undefined` and warns when the lookup was forbidden, distinct from `[]` for a
 * space with no libraries.
 *
 * Implicit callers degrade to the space scope rather than failing a command the user did
 * not aim at libraries.
 * @param consequence - What the command does without libraries, for the warning.
 */
export async function listLibrariesOrDegrade(
  spaceId: string,
  consequence: string,
): Promise<Library[] | undefined> {
  try {
    return await listLibraries(spaceId);
  } catch (error) {
    if (isLibraryDiscoveryRefused(error)) {
      warnLibrariesUnavailable(error, consequence);
      return undefined;
    }
    throw error;
  }
}

export const listWritableLibrariesOrDegrade = async (
  spaceId: string,
  consequence: string,
): Promise<Library[] | undefined> => {
  const libraries = await listLibrariesOrDegrade(spaceId, consequence);
  return libraries?.filter((library) => library.accessLevel === "write");
};

/**
 * Builds a resolver mapping any shared `asset_folder_id` to its top-level
 * library root id (walking `parent_id` up). Fetches the space's shared folders
 * once. Used to group referenced shared assets by library.
 */
export async function buildLibraryRootResolver(
  spaceId: string,
): Promise<(assetFolderId: number) => number> {
  let folders: SharedAssetFolder[];
  try {
    const { data } = await getMapiClient().sharedAssetFolders.list({
      path: { space_id: Number(spaceId) },
      throwOnError: true,
    });
    folders = data?.shared_asset_folders ?? [];
  } catch (maybeError) {
    handleAPIError("list_shared_asset_folders", toError(maybeError));
  }
  const parentById = new Map<number, number | null>();
  for (const folder of folders) {
    parentById.set(folder.id, folder.parent_id ?? null);
  }
  return (assetFolderId: number): number => {
    let current = assetFolderId;
    const seen = new Set<number>();
    while (!seen.has(current)) {
      seen.add(current);
      const parent = parentById.get(current);
      if (parent === null || parent === undefined) {
        return current;
      }
      current = parent;
    }
    return current;
  };
}

/** Throws if the active space cannot write to the target library. */
export async function assertLibraryWritable(spaceId: string, libraryId: number): Promise<Library> {
  const library = (await listLibraries(spaceId)).find((candidate) => candidate.id === libraryId);
  if (!library) {
    throw new Error(`Library ${libraryId} is not accessible from space ${spaceId}.`);
  }
  if (library.accessLevel !== "write") {
    throw new Error(
      `Library "${library.name}" (${libraryId}) is read-only for space ${spaceId}. No assets were pushed.`,
    );
  }
  return library;
}
