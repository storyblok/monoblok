import { Buffer } from "node:buffer";
import { basename, extname, join } from "pathe";
import { Readable, Transform, Writable } from "node:stream";
import type { Sema } from "async-sema";
import { readdir, readFile, unlink } from "node:fs/promises";
import { appendToFile, fileExists, saveToFile } from "../../utils/filesystem";
import { toError } from "../../utils/error/error";
import type { RegionCode } from "../../constants";
import { SUPPORTED_ASSET_EXTENSIONS } from "../../constants";
import {
  createAsset,
  createAssetFolder,
  createSharedAsset,
  createSharedAssetFolder,
  createSharedInternalTag,
  downloadAssetFile,
  downloadFile,
  fetchAssetFolders,
  fetchAssets,
  fetchSharedAssetFolders,
  fetchSharedAssets,
  fetchSharedInternalTags,
  getSharedAsset,
  getSharedAssetFolder,
  updateAsset,
  updateAssetFolder,
  updateSharedAsset,
  updateSharedAssetFolder,
} from "./actions";
import type {
  Asset,
  AssetFolder,
  AssetFolderCreate,
  AssetFolderMap,
  AssetFolderUpdate,
  AssetInternalTagsByName,
  AssetListQuery,
  AssetMap,
  AssetUpdate,
  AssetUpload,
  UnmappedAssetInternalTag,
} from "./types";
import { getMapiClient } from "../../api";
import { handleAPIError, requestFailure } from "../../utils/error/api-error";
import { createPipelineBackpressureLock } from "../../utils/backpressure-lock";
import {
  extractAssetSizeFromFilename,
  getAssetBinaryFilename,
  getAssetFilename,
  getFolderFilename,
  getSidecarFilename,
  isRemoteSource,
  loadSidecarAssetData,
  toAssetUpload,
} from "./utils";

let _pipelineSlot: Sema | null = null;
const getPipelineSlot = (): Sema => {
  if (!_pipelineSlot) {
    _pipelineSlot = createPipelineBackpressureLock();
  }
  return _pipelineSlot;
};

export const fetchAssetsStream = ({
  spaceId,
  params = {},
  fetchPage = fetchAssets,
  setTotalAssets,
  setTotalPages,
  onIncrement,
  onPageSuccess,
  onPageError,
}: {
  spaceId: string;
  params?: AssetListQuery;
  /** Page fetcher; defaults to the space `fetchAssets`. Shared libraries inject a `fetchSharedAssets` binding. */
  fetchPage?: typeof fetchAssets;
  setTotalAssets?: (total: number) => void;
  setTotalPages?: (totalPages: number) => void;
  onIncrement?: () => void;
  onPageSuccess?: (page: number, total: number) => void;
  onPageError?: (error: Error, page: number, total: number) => void;
}) => {
  const listGenerator = async function* assetListIterator() {
    let perPage = 100;
    let page = 1;
    let totalPages = 1;
    setTotalPages?.(totalPages);

    while (page <= totalPages) {
      try {
        const result = await fetchPage({
          spaceId,
          params: {
            ...params,
            per_page: perPage,
            page,
          },
        });

        const { headers, assets } = result;
        const total = Number(headers.get("Total"));
        perPage = Number(headers.get("Per-Page")) || perPage;
        totalPages = Math.max(1, Math.ceil(total / perPage));
        setTotalAssets?.(total);
        setTotalPages?.(totalPages);
        onPageSuccess?.(page, totalPages);

        for (const asset of assets) {
          yield asset;
        }

        page += 1;
      } catch (maybeError) {
        onPageError?.(toError(maybeError), page, totalPages);
        break;
      } finally {
        onIncrement?.();
      }
    }
  };

  return Readable.from(listGenerator());
};

/**
 * Streams assets from a shared library via the `shared_assets` endpoints,
 * filtered to `libraryId`. Reuses the space pagination loop by injecting a
 * `fetchSharedAssets` page fetcher.
 */
export const fetchSharedAssetsStream = ({
  spaceId,
  libraryId,
  ...rest
}: {
  spaceId: string;
  libraryId: number;
  params?: AssetListQuery;
  setTotalAssets?: (total: number) => void;
  setTotalPages?: (totalPages: number) => void;
  onIncrement?: () => void;
  onPageSuccess?: (page: number, total: number) => void;
  onPageError?: (error: Error, page: number, total: number) => void;
}) =>
  fetchAssetsStream({
    spaceId,
    ...rest,
    fetchPage: ({ params }) => fetchSharedAssets({ spaceId, libraryId, params }),
  });

export const downloadAssetStream = ({
  assetToken,
  region,
  onIncrement,
  onAssetSuccess,
  onAssetError,
  shouldStop,
  onAssetNotSent,
}: {
  assetToken?: string;
  region?: RegionCode;
  onIncrement?: () => void;
  onAssetSuccess?: (asset: Asset) => void;
  onAssetError?: (error: Error, asset: Asset) => void;
  /** Checked before each download is sent. Once it returns `true`, the asset is dropped. */
  shouldStop?: () => boolean;
  onAssetNotSent?: (asset: Asset) => void;
}) => {
  const processing = new Set<Promise<unknown>>();

  return new Transform({
    objectMode: true,
    async transform(asset: Asset, _encoding, callback) {
      if (shouldStop?.()) {
        onAssetNotSent?.(asset);
        callback();
        return;
      }
      await getPipelineSlot().acquire();
      // The stop may have been set while this download waited for a slot.
      if (shouldStop?.()) {
        getPipelineSlot().release();
        onAssetNotSent?.(asset);
        callback();
        return;
      }

      const task = downloadAssetFile(asset, { assetToken, region })
        .then((fileBuffer) => {
          if (!fileBuffer) {
            throw new Error("Invalid asset file!");
          }
          onAssetSuccess?.(asset);
          this.push({ asset, fileBuffer });
        })
        .catch((maybeError) => {
          onAssetError?.(toError(maybeError), asset);
        })
        .finally(() => {
          onIncrement?.();
          getPipelineSlot().release();
          processing.delete(task);
        });
      processing.add(task);

      callback();
    },
    flush(callback) {
      Promise.allSettled(processing).finally(() => callback());
    },
  });
};

export type WriteAssetTransport = (asset: Asset, fileBuffer: ArrayBuffer) => Promise<Asset>;

export const makeWriteAssetFSTransport =
  ({ directoryPath }: { directoryPath: string }): WriteAssetTransport =>
  async (asset, fileBuffer) => {
    const assetBinaryPath = join(directoryPath, getAssetBinaryFilename(asset));
    const assetPath = join(directoryPath, getAssetFilename(asset));
    await saveToFile(assetBinaryPath, Buffer.from(fileBuffer));
    await saveToFile(assetPath, JSON.stringify(asset, null, 2));
    return asset;
  };

export const writeAssetStream = ({
  writeAsset,
  onIncrement,
  onAssetSuccess,
  onAssetError,
}: {
  writeAsset: WriteAssetTransport;
  onIncrement?: () => void;
  onAssetSuccess?: (asset: Asset) => void;
  onAssetError?: (error: Error, asset: Asset) => void;
}) => {
  const processing = new Set<Promise<void>>();

  return new Writable({
    objectMode: true,
    async write(payload: { asset: Asset; fileBuffer: ArrayBuffer }, _encoding, callback) {
      await getPipelineSlot().acquire();

      const task = (async () => {
        try {
          await writeAsset(payload.asset, payload.fileBuffer);
          onAssetSuccess?.(payload.asset);
        } catch (maybeError) {
          onAssetError?.(toError(maybeError), payload.asset);
        }
      })();

      processing.add(task);
      task.finally(() => {
        onIncrement?.();
        getPipelineSlot().release();
        processing.delete(task);
      });

      callback();
    },
    final(callback) {
      Promise.all(processing).finally(() => callback());
    },
  });
};

export const fetchAssetFoldersStream = ({
  spaceId,
  setTotalFolders,
  onSuccess,
  onError,
}: {
  spaceId: string;
  setTotalFolders?: (total: number) => void;
  onSuccess?: (folders: AssetFolder[]) => void;
  onError?: (error: Error) => void;
}) => {
  const listGenerator = async function* folderListIterator() {
    try {
      const result = await fetchAssetFolders({ spaceId });
      const { asset_folders } = result;
      const total = asset_folders.length;
      setTotalFolders?.(total);
      onSuccess?.(asset_folders);

      for (const folder of asset_folders) {
        yield folder;
      }
    } catch (maybeError) {
      onError?.(toError(maybeError));
    }
  };

  return Readable.from(listGenerator());
};

/**
 * Streams a library's shared folders (the library root and its descendants)
 * via the `shared_asset_folders` endpoints.
 */
export const fetchSharedAssetFoldersStream = ({
  spaceId,
  libraryId,
  setTotalFolders,
  onSuccess,
  onError,
}: {
  spaceId: string;
  libraryId: number;
  setTotalFolders?: (total: number) => void;
  onSuccess?: (folders: AssetFolder[]) => void;
  onError?: (error: Error) => void;
}) => {
  const listGenerator = async function* sharedFolderListIterator() {
    try {
      const { asset_folders } = await fetchSharedAssetFolders({ spaceId, libraryId });
      setTotalFolders?.(asset_folders.length);
      onSuccess?.(asset_folders);

      for (const folder of asset_folders) {
        yield folder;
      }
    } catch (maybeError) {
      onError?.(toError(maybeError));
    }
  };

  return Readable.from(listGenerator());
};

export type WriteAssetFolderTransport = (folder: AssetFolder) => Promise<AssetFolder>;

export const makeWriteAssetFolderFSTransport =
  ({ directoryPath }: { directoryPath: string }): WriteAssetFolderTransport =>
  async (folder) => {
    const filename = getFolderFilename(folder);
    await saveToFile(join(directoryPath, "folders", filename), JSON.stringify(folder, null, 2));
    return folder;
  };

export const writeAssetFolderStream = ({
  writeAssetFolder,
  onIncrement,
  onFolderSuccess,
  onFolderError,
}: {
  writeAssetFolder: WriteAssetFolderTransport;
  onIncrement?: () => void;
  onFolderSuccess?: (folder: AssetFolder) => void;
  onFolderError?: (error: Error, folder: AssetFolder) => void;
}) => {
  const processing = new Set<Promise<void>>();

  return new Writable({
    objectMode: true,
    async write(folder: AssetFolder, _encoding, callback) {
      await getPipelineSlot().acquire();

      const task = (async () => {
        try {
          await writeAssetFolder(folder);
          onFolderSuccess?.(folder);
        } catch (maybeError) {
          onFolderError?.(toError(maybeError), folder);
        }
      })();

      processing.add(task);
      task.finally(() => {
        onIncrement?.();
        getPipelineSlot().release();
        processing.delete(task);
      });

      callback();
    },
    final(callback) {
      Promise.all(processing).finally(() => callback());
    },
  });
};

export interface ReadLocalAssetFolderOptions {
  directoryPath: string;
  setTotalFolders?: (total: number) => void;
  onFolderError?: (error: Error) => void;
  /**
   * Skip root folders (`parent_id == null`). Shared libraries are themselves
   * root shared folders that only exist in org context, so pushing one from a
   * space 403s. Their children still resolve: a child's `parent_id` is the
   * library's real id, which the upsert resolves without the root being pushed.
   */
  skipRootFolders?: boolean;
  onFolderSkip?: () => void;
}

export interface LocalAssetFolderPayload {
  folder: AssetFolder;
  context: {
    localFilePath: string;
  };
}

export const readLocalAssetFoldersStream = ({
  directoryPath,
  setTotalFolders,
  onFolderError,
  skipRootFolders,
  onFolderSkip,
}: ReadLocalAssetFolderOptions) => {
  const iterator = async function* readFolders() {
    try {
      const files = await readdir(directoryPath);
      const jsonFiles = new Set(files.filter((file) => file.endsWith(".json")));
      setTotalFolders?.(jsonFiles.size);

      const processed = new Set<number>();
      let maxIterations = jsonFiles.size * jsonFiles.size;
      while (jsonFiles.size > 0 && maxIterations-- > 0) {
        for (const file of jsonFiles) {
          try {
            const filePath = join(directoryPath, file);
            const content = await readFile(filePath, "utf8");
            const folder = JSON.parse(content) as AssetFolder;
            jsonFiles.delete(file);
            // Skip root folders when requested, but still mark them processed so
            // their children resolve their parent and are not postponed forever.
            if (skipRootFolders && !folder.parent_id) {
              processed.add(folder.id);
              onFolderSkip?.();
              continue;
            }
            // We must ensure the parent folder was already processed before
            // we can pass it to the next step in the pipeline. Otherwise,
            // mapping from local to remote parent ID does not work correctly.
            if (!folder.parent_id || processed.has(folder.parent_id)) {
              processed.add(folder.id);
              yield {
                folder,
                context: {
                  localFilePath: filePath,
                },
              } satisfies LocalAssetFolderPayload;
            }
            // If the parent folder has not been processed yet, we postpone
            // handling of the current folder by moving it to the end of the
            // queue.
            else {
              jsonFiles.add(file);
            }
          } catch (maybeError) {
            onFolderError?.(toError(maybeError));
          }
        }
      }
      if (jsonFiles.size > 0) {
        onFolderError?.(
          new Error(`Unable to resolve folder dependencies for: ${[...jsonFiles].join(", ")}`),
        );
      }
    } catch (maybeError) {
      const error = toError(maybeError);
      if ("code" in error && error.code === "ENOENT") {
        return;
      }
      onFolderError?.(error);
    }
  };
  return Readable.from(iterator());
};

export type CreateAssetFolderTransport = (folder: AssetFolderCreate) => Promise<AssetFolder>;

export const makeCreateAssetFolderAPITransport =
  ({ spaceId }: { spaceId: string }): CreateAssetFolderTransport =>
  (folder) =>
    createAssetFolder(
      {
        name: folder.name,
        parent_id: folder.parent_id ?? undefined,
      },
      {
        spaceId,
      },
    );

export type UpdateAssetFolderTransport = (
  id: number,
  folder: AssetFolderUpdate,
) => Promise<AssetFolderUpdate>;

export const makeUpdateAssetFolderAPITransport =
  ({ spaceId }: { spaceId: string }): UpdateAssetFolderTransport =>
  (id, folder) =>
    updateAssetFolder(id, folder, { spaceId });

export type GetAssetFolderTransport = (folderId: number) => Promise<AssetFolder | undefined>;

export const makeGetAssetFolderAPITransport =
  ({ spaceId }: { spaceId: string }): GetAssetFolderTransport =>
  async (folderId) => {
    const { data, error, response } = await getMapiClient().assetFolders.get(folderId, {
      path: {
        space_id: Number(spaceId),
      },
    });

    if (!response.ok && response.status !== 404) {
      handleAPIError("pull_asset_folder", requestFailure({ error, response }));
    }

    return data?.asset_folder;
  };

export type CleanupAssetFolderTransport = (context: { localFilePath: string }) => Promise<void>;

export const makeCleanupAssetFolderFSTransport =
  (): CleanupAssetFolderTransport =>
  async ({ localFilePath }) =>
    await unlink(localFilePath);

export const upsertAssetFolderStream = ({
  transports,
  maps,
  onIncrement,
  onFolderSuccess,
  onFolderError,
}: {
  transports: {
    getAssetFolder: GetAssetFolderTransport;
    createAssetFolder: CreateAssetFolderTransport;
    updateAssetFolder: UpdateAssetFolderTransport;
    appendAssetFolderManifest: AppendAssetFolderManifestTransport;
    cleanupAssetFolder?: CleanupAssetFolderTransport;
  };
  maps: { assetFolders: AssetFolderMap };
  onIncrement?: () => void;
  onFolderSuccess?: (
    localFolder: AssetFolder,
    remoteFolder: AssetFolder | (AssetFolderUpdate & { id: number }),
  ) => void;
  onFolderError?: (error: Error, folder: AssetFolder) => void;
}) => {
  return new Writable({
    objectMode: true,
    async write({ folder, context }: LocalAssetFolderPayload, _encoding, callback) {
      try {
        const remoteParentId =
          folder.parent_id && (maps.assetFolders.get(folder.parent_id) || folder.parent_id);
        const remoteFolderId = maps.assetFolders.get(folder.id) || folder.id;
        const upsertFolder = {
          ...folder,
          id: remoteFolderId,
          parent_id: remoteParentId,
        };
        // If a remote folder already exists, we must not create a new folder.
        // This can happen when the user resumes a failed push or runs push multiple times.
        const existingRemoteFolder = await transports.getAssetFolder(remoteFolderId);
        const newRemoteFolder = existingRemoteFolder
          ? {
              id: remoteFolderId,
              ...(await transports.updateAssetFolder(remoteFolderId, {
                ...upsertFolder,
                parent_id: remoteParentId !== null ? remoteParentId : undefined,
              })),
            }
          : await transports.createAssetFolder(upsertFolder);

        // If folder is already mapped it must also be in the manifest already.
        if (!maps.assetFolders.get(folder.id)) {
          await transports.appendAssetFolderManifest(folder, newRemoteFolder);
        }

        await transports.cleanupAssetFolder?.({ localFilePath: context.localFilePath });

        onFolderSuccess?.(folder, newRemoteFolder);
      } catch (maybeError) {
        onFolderError?.(toError(maybeError), folder);
      } finally {
        onIncrement?.();
        callback();
      }
    },
  });
};

export interface LocalAssetPayload {
  asset: Asset | AssetUpload;
  context: {
    fileBuffer: ArrayBuffer;
    assetBinaryPath: string;
    assetPath?: string;
  };
}

export const readLocalAssetsStream = ({
  directoryPath,
  setTotalAssets,
  onAssetError,
}: {
  directoryPath: string;
  setTotalAssets?: (total: number) => void;
  /** Called for per-file read/parse failures; receives the file path that failed. */
  onAssetError?: (error: Error, filePath: string) => void;
}) => {
  const iterator = async function* readAssets() {
    try {
      const files = await readdir(directoryPath);
      const binaryFiles = files.filter((f) =>
        SUPPORTED_ASSET_EXTENSIONS.has(extname(f).toLowerCase()),
      );
      setTotalAssets?.(binaryFiles.length);
      for (const file of binaryFiles) {
        const binaryFilePath = join(directoryPath, file);
        try {
          const sidecar = await loadSidecarAssetData(binaryFilePath);
          const shortFilename: string =
            sidecar.short_filename ||
            (sidecar.filename ? basename(sidecar.filename) : undefined) ||
            file;
          const asset: AssetUpload = {
            ...toAssetUpload(sidecar, shortFilename),
            // Carry the read-only tag detail for source→target tag-name
            // translation in `processAsset`; it is stripped before the API call.
            ...(sidecar.internal_tags_list
              ? { internal_tags_list: sidecar.internal_tags_list }
              : {}),
          };
          const fileBuffer = (await readFile(binaryFilePath)) as unknown as ArrayBuffer;
          const sidecarPath = getSidecarFilename(binaryFilePath);
          yield {
            asset,
            context: {
              fileBuffer,
              assetBinaryPath: binaryFilePath,
              assetPath: sidecarPath,
            },
          } satisfies LocalAssetPayload;
        } catch (maybeError) {
          onAssetError?.(toError(maybeError), binaryFilePath);
        }
      }
    } catch (maybeError) {
      // A missing directory is normal (e.g. a shared-library space that has never
      // pulled assets). Treat it as empty — yield nothing, set total to 0.
      if ((maybeError as NodeJS.ErrnoException).code === "ENOENT") {
        setTotalAssets?.(0);
        return;
      }
      // Any other directory-level failure (EPERM, etc.) is genuinely unexpected;
      // rethrow so the pipeline rejects and the outer error handler surfaces it.
      throw maybeError;
    }
  };
  return Readable.from(iterator());
};

export const readSingleAssetStream = ({
  asset,
  assetBinaryPath,
  onAssetError,
}: {
  asset: AssetUpload;
  assetBinaryPath: string;
  onAssetError?: (error: Error) => void;
}) => {
  const iterator = async function* readSingleAsset() {
    try {
      if (!isRemoteSource(assetBinaryPath) && !(await fileExists(assetBinaryPath))) {
        throw new Error("Asset path must point to a file.");
      }
      const fileBuffer = (
        isRemoteSource(assetBinaryPath)
          ? await downloadFile(assetBinaryPath)
          : await readFile(assetBinaryPath)
      ) as ArrayBuffer;

      yield {
        asset,
        context: {
          fileBuffer,
          assetBinaryPath,
        },
      } satisfies LocalAssetPayload;
    } catch (maybeError) {
      onAssetError?.(toError(maybeError));
    }
  };
  return Readable.from(iterator());
};

export type CreateAssetTransport = (asset: AssetUpload, fileBuffer: ArrayBuffer) => Promise<Asset>;

export const makeCreateAssetAPITransport =
  ({ spaceId }: { spaceId: string }): CreateAssetTransport =>
  (asset, fileBuffer) =>
    createAsset(asset, fileBuffer, { spaceId });

export type UpdateAssetTransport = (
  id: number,
  asset: AssetUpdate & { short_filename?: string },
  fileBuffer?: ArrayBuffer,
) => Promise<void>;

export const makeUpdateAssetAPITransport =
  ({ spaceId }: { spaceId: string }): UpdateAssetTransport =>
  (id, asset, fileBuffer) =>
    updateAsset(id, asset, { spaceId, fileBuffer });

export type AppendAssetManifestTransport = (
  localAsset: { id: Asset["id"]; filename?: string },
  remoteAsset: { id: Asset["id"]; filename?: string },
) => Promise<void>;

export const makeAppendAssetManifestFSTransport =
  ({ manifestFile }: { manifestFile: string }): AppendAssetManifestTransport =>
  async (localAsset, remoteAsset) => {
    const createdAt = new Date().toISOString();
    await appendToFile(
      manifestFile,
      JSON.stringify({
        old_id: localAsset.id,
        new_id: remoteAsset.id,
        old_filename: localAsset.filename,
        new_filename: remoteAsset.filename,
        created_at: createdAt,
      }),
    );
  };

export type AppendAssetFolderManifestTransport = (
  localFolder: { id: AssetFolder["id"] },
  remoteFolder: { id: AssetFolder["id"] },
) => Promise<void>;

export const makeAppendAssetFolderManifestFSTransport =
  ({ manifestFile }: { manifestFile: string }): AppendAssetFolderManifestTransport =>
  async (localFolder, remoteFolder) => {
    const createdAt = new Date().toISOString();
    await appendToFile(
      manifestFile,
      JSON.stringify({
        old_id: localFolder.id,
        new_id: remoteFolder.id,
        created_at: createdAt,
      }),
    );
  };

/**
 * Translates source-space internal tag ids to target-space ids by looking up the
 * source tag names carried in the pulled sidecar.
 */
const mapInternalTagIds = (
  sourceIds: ReadonlyArray<number | string> | null | undefined,
  sourceTags: ReadonlyArray<{ id?: number; name?: string }> | null | undefined,
  assetInternalTagsByName: AssetInternalTagsByName,
  onUnmappedTag?: (tag: UnmappedAssetInternalTag) => void,
): number[] => {
  if (!sourceIds || sourceIds.length === 0) {
    return [];
  }
  const sourceNamesById = new Map<number, string>();
  for (const tag of sourceTags ?? []) {
    if (typeof tag?.id === "number" && typeof tag.name === "string") {
      sourceNamesById.set(tag.id, tag.name);
    }
  }
  const mapped: number[] = [];
  for (const raw of sourceIds) {
    const sourceId = Number(raw);
    const sourceName = sourceNamesById.get(sourceId);
    const targetId =
      typeof sourceName === "string" ? assetInternalTagsByName.get(sourceName) : undefined;
    if (typeof targetId === "number") {
      mapped.push(targetId);
    } else {
      onUnmappedTag?.({ sourceId, name: sourceName });
    }
  }
  return mapped;
};

export type GetAssetTransport = (assetId: number) => Promise<Asset | undefined>;

export const makeGetAssetAPITransport =
  ({ spaceId }: { spaceId: string }): GetAssetTransport =>
  async (assetId: number) => {
    const { data, error, response } = await getMapiClient().assets.get(assetId, {
      path: {
        space_id: Number(spaceId),
      },
    });

    if (!response.ok && response.status !== 404) {
      handleAPIError("pull_asset", requestFailure({ error, response }));
    }

    if (data?.deleted_at) {
      return undefined;
    }

    return data;
  };

export type CleanupAssetTransport = (context: {
  assetBinaryPath: string;
  assetPath?: string;
}) => Promise<void>;

const saveDelete = async (filePath: string) => {
  if (await fileExists(filePath)) {
    await unlink(filePath);
  }
};
export const makeCleanupAssetFSTransport =
  (): CleanupAssetTransport =>
  async ({ assetBinaryPath, assetPath }) => {
    const assetOrSidecarPath = assetPath || getSidecarFilename(assetBinaryPath);
    await Promise.all([
      assetBinaryPath && saveDelete(assetBinaryPath),
      assetOrSidecarPath && saveDelete(assetOrSidecarPath),
    ]);
  };

const hasId = (a: unknown): a is { id: number } => {
  return !!a && typeof a === "object" && "id" in a && typeof (a as any).id === "number";
};
const hasProp = <K extends string>(a: unknown, key: K): a is Record<K, string> =>
  !!a && typeof a === "object" && key in a && typeof (a as any)[key] === "string";

const processAsset = async ({
  localAsset,
  fileBuffer,
  assetBinaryPath,
  assetPath,
  transports,
  maps,
  onUnmappedTag,
}: {
  localAsset: Asset | AssetUpload;
  fileBuffer: ArrayBuffer;
  assetBinaryPath: string;
  assetPath?: string;
  transports: {
    getAsset: GetAssetTransport;
    createAsset: CreateAssetTransport;
    updateAsset: UpdateAssetTransport;
    appendAssetManifest: AppendAssetManifestTransport;
    cleanupAsset?: CleanupAssetTransport;
  };
  maps: {
    assets: AssetMap;
    assetFolders: AssetFolderMap;
    assetInternalTagsByName?: AssetInternalTagsByName;
    resolveSharedTagIds?: SharedTagResolver;
  };
  onUnmappedTag?: (tag: UnmappedAssetInternalTag) => void;
}): Promise<{ status: "created" | "updated"; remoteAsset: Asset }> => {
  const remoteFolderId =
    localAsset.asset_folder_id &&
    (maps.assetFolders.get(localAsset.asset_folder_id) || localAsset.asset_folder_id);
  const remoteAssetId = hasId(localAsset)
    ? maps.assets.get(localAsset.id)?.new.id || localAsset.id
    : undefined;
  const remoteAsset = remoteAssetId ? await transports.getAsset(remoteAssetId) : null;

  const sourceTags = localAsset.internal_tags_list;
  // Library pushes resolve to the library's shared tags (creating missing ones);
  // cross-space pushes map through the target space's tags by name; same-space
  // pushes keep their IDs. Async because shared resolution may create tags.
  const resolveInternalTagIds = async (
    sourceIds: ReadonlyArray<number | string> | undefined,
  ): Promise<number[]> => {
    if (maps.resolveSharedTagIds) {
      return maps.resolveSharedTagIds(sourceIds, sourceTags);
    }
    return maps.assetInternalTagsByName
      ? mapInternalTagIds(sourceIds, sourceTags, maps.assetInternalTagsByName, onUnmappedTag)
      : (sourceIds ?? []).map((id) => Number(id));
  };

  let newRemoteAsset: Asset;
  let status: "created" | "updated";
  if (remoteAsset) {
    // Build only the writable metadata fields for the API update.
    // Read-only fields (filename, short_filename, etc.) are intentionally excluded.
    const updateTagIds = localAsset.internal_tag_ids
      ? await resolveInternalTagIds(localAsset.internal_tag_ids)
      : remoteAsset.internal_tag_ids;
    // `AssetUpdate` keeps `null` for the nullable fields (alt/title/copyright/
    // source/is_private/focus); `publish_at`/`expire_at`/`meta_data` are
    // non-nullable in the spec, so their `null` source values are dropped.
    const nullToUndef = <T>(v: T | null | undefined): T | undefined => v ?? undefined;
    const updatePayload: AssetUpdate = {
      asset_folder_id: remoteFolderId,
      alt: "alt" in localAsset ? localAsset.alt : remoteAsset.alt,
      title: "title" in localAsset ? localAsset.title : remoteAsset.title,
      copyright: "copyright" in localAsset ? localAsset.copyright : remoteAsset.copyright,
      source: "source" in localAsset ? localAsset.source : remoteAsset.source,
      is_private: "is_private" in localAsset ? localAsset.is_private : remoteAsset.is_private,
      focus: "focus" in localAsset ? localAsset.focus : remoteAsset.focus,
      expire_at: nullToUndef(
        "expire_at" in localAsset ? localAsset.expire_at : remoteAsset.expire_at,
      ),
      publish_at: nullToUndef(
        "publish_at" in localAsset ? localAsset.publish_at : remoteAsset.publish_at,
      ),
      internal_tag_ids: updateTagIds,
      meta_data: nullToUndef(
        "meta_data" in localAsset ? localAsset.meta_data : remoteAsset.meta_data,
      ),
    };

    // Always perform the full replace flow (sign → S3 upload → finalize)
    // and update metadata. No change detection — see ADR-0003.
    await transports.updateAsset(
      remoteAsset.id,
      { ...updatePayload, short_filename: remoteAsset.short_filename },
      fileBuffer,
    );
    // updateAsset returns void; the remote asset's readonly fields are unchanged.
    // `Asset.is_private` is a required boolean while `updatePayload.is_private`
    // is nullable — coerce back to the remote value when unset.
    newRemoteAsset = {
      ...remoteAsset,
      ...updatePayload,
      is_private: updatePayload.is_private ?? remoteAsset.is_private,
    };
    status = "updated";
  } else if (hasProp(localAsset, "short_filename")) {
    // `internal_tags_list` is server-managed (read-only) and is dropped by
    // `toAssetUpload`. `internal_tag_ids` is rewritten through
    // `maps.assetInternalTagsByName` (or the shared-library resolver) so
    // source-space IDs are translated to target-space IDs before the create
    // call. When the source has no tag metadata, omit the field entirely so
    // mapi-client skips the follow-up metadata PUT for tagless assets.
    const mappedTagIds = localAsset.internal_tag_ids
      ? await resolveInternalTagIds(localAsset.internal_tag_ids)
      : undefined;
    // Storyblok only keeps the `<width>x<height>` folder in the CDN URL when it
    // was supplied at upload time; it is not derived server-side from the file.
    // Carry it over from the source asset's filename so pushed assets keep it.
    const size = hasProp(localAsset, "size")
      ? localAsset.size
      : hasProp(localAsset, "filename")
        ? extractAssetSizeFromFilename(localAsset.filename)
        : undefined;
    // Drop the source (untranslated) `internal_tag_ids` carried by
    // `toAssetUpload` and re-add the target-space ids only when the source had
    // tag metadata, so tagless assets omit the field entirely.
    const { internal_tag_ids: _sourceTagIds, ...uploadBase } = toAssetUpload(
      localAsset,
      localAsset.short_filename,
    );
    const createPayload: AssetUpload = {
      ...uploadBase,
      asset_folder_id: remoteFolderId ?? undefined,
      ...(mappedTagIds !== undefined ? { internal_tag_ids: mappedTagIds } : {}),
      ...(size !== undefined ? { size } : {}),
    };
    newRemoteAsset = await transports.createAsset(createPayload, fileBuffer);
    status = "created";
  } else {
    throw new Error("Could neither create nor update the asset: Missing ID and Filename");
  }

  // This leads to (temporary) duplicate entries of mappings with the same IDs.
  // We can't check the map for existing entries and skip if we find one,
  // because the asset might have a new filename which must be reflected in the
  // map.
  if (hasId(localAsset)) {
    await transports.appendAssetManifest(localAsset, newRemoteAsset);
  }
  await transports.cleanupAsset?.({ assetBinaryPath, assetPath });

  return { status, remoteAsset: newRemoteAsset };
};

export const upsertAssetStream = ({
  transports,
  maps,
  onIncrement,
  onAssetSuccess,
  onAssetError,
  onUnmappedTag,
}: {
  transports: {
    getAsset: GetAssetTransport;
    createAsset: CreateAssetTransport;
    updateAsset: UpdateAssetTransport;
    appendAssetManifest: AppendAssetManifestTransport;
    cleanupAsset?: CleanupAssetTransport;
  };
  maps: {
    assets: AssetMap;
    assetFolders: AssetFolderMap;
    assetInternalTagsByName?: AssetInternalTagsByName;
    resolveSharedTagIds?: SharedTagResolver;
  };
  onIncrement?: () => void;
  onAssetSuccess?: (localAsset: Asset | AssetUpload, remoteAsset: Asset) => void;
  onAssetError?: (error: Error, asset: Asset | AssetUpload) => void;
  onUnmappedTag?: (tag: UnmappedAssetInternalTag) => void;
}) => {
  const processing = new Set<Promise<void>>();

  return new Writable({
    objectMode: true,
    async write({ asset: localAsset, context }: LocalAssetPayload, _encoding, callback) {
      await getPipelineSlot().acquire();
      const task = (async () => {
        try {
          const { remoteAsset } = await processAsset({
            localAsset,
            fileBuffer: context.fileBuffer,
            assetBinaryPath: context.assetBinaryPath,
            assetPath: context.assetPath,
            transports,
            maps,
            onUnmappedTag,
          });

          onAssetSuccess?.(localAsset, remoteAsset);
        } catch (maybeError) {
          onAssetError?.(toError(maybeError), localAsset);
        }
      })();

      processing.add(task);
      task.finally(() => {
        onIncrement?.();
        getPipelineSlot().release();
        processing.delete(task);
      });

      callback();
    },
    final(callback) {
      Promise.all(processing).finally(() => callback());
    },
  });
};

/**
 * Shared (library) transport factories. These mirror their space-scoped
 * counterparts above but bind to the `shared_*` API actions, so the existing
 * upsert/write streams can drive a library scope unchanged.
 */
export const makeCreateSharedAssetAPITransport =
  ({ spaceId }: { spaceId: string }): CreateAssetTransport =>
  (asset, fileBuffer) =>
    createSharedAsset(asset, fileBuffer, { spaceId });

export const makeUpdateSharedAssetAPITransport =
  ({ spaceId }: { spaceId: string }): UpdateAssetTransport =>
  (id, asset, fileBuffer) =>
    updateSharedAsset(id, asset, { spaceId, fileBuffer });

export const makeGetSharedAssetAPITransport =
  ({ spaceId }: { spaceId: string }): GetAssetTransport =>
  async (assetId: number) => {
    const data = await getSharedAsset(assetId, { spaceId });
    if (data?.deleted_at) {
      return undefined;
    }
    return data;
  };

export const makeCreateSharedAssetFolderAPITransport =
  ({ spaceId }: { spaceId: string }): CreateAssetFolderTransport =>
  (folder) =>
    createSharedAssetFolder(
      {
        name: folder.name,
        parent_id: folder.parent_id ?? undefined,
      },
      { spaceId },
    );

export const makeUpdateSharedAssetFolderAPITransport =
  ({ spaceId }: { spaceId: string }): UpdateAssetFolderTransport =>
  // Whitelist mutable fields only. Pulled sidecars carry org-managed fields
  // (`asset_folder_access`, `regions`, `uuid`, `id`); forwarding them on a
  // space-context update 403s. Mirror the create transport.
  (id, folder) =>
    updateSharedAssetFolder(
      id,
      {
        name: folder.name,
        parent_id: folder.parent_id ?? undefined,
      },
      { spaceId },
    );

export const makeGetSharedAssetFolderAPITransport =
  ({ spaceId }: { spaceId: string }): GetAssetFolderTransport =>
  (folderId) =>
    getSharedAssetFolder(folderId, { spaceId });

export type SharedTagResolver = (
  sourceIds: ReadonlyArray<number | string> | undefined,
  sourceTags: ReadonlyArray<{ id?: number; name?: string }> | null | undefined,
) => Promise<number[]>;

/**
 * Builds a resolver that maps a local asset's `internal_tag_ids` to the
 * matching shared (library-scoped) tag IDs for a library push, creating any
 * missing tags in the library (`asset_folder_id` = library root). Uses the
 * asset's `internal_tags_list` (`[{ id, name }]`) to map local IDs to names;
 * IDs whose name is unknown are dropped. The library's tag list is fetched once
 * and cached per push run. Mirrors `mapInternalTagIds` for the space scope so
 * the shared create and update paths remap identically.
 */
export const makeSharedTagResolver = ({
  spaceId,
  libraryId,
}: {
  spaceId: string;
  libraryId: number;
}): SharedTagResolver => {
  let libraryTags: { id: number; name: string }[] | undefined;
  const ensureTags = async () => {
    if (!libraryTags) {
      libraryTags = await fetchSharedInternalTags({ spaceId, libraryId });
    }
    return libraryTags;
  };

  return async (sourceIds, sourceTags) => {
    if (!sourceIds || sourceIds.length === 0) {
      return [];
    }

    const nameByLocalId = new Map<number, string>();
    for (const tag of sourceTags ?? []) {
      if (typeof tag?.id === "number" && typeof tag.name === "string") {
        nameByLocalId.set(tag.id, tag.name);
      }
    }
    const existing = await ensureTags();
    const idByName = new Map(existing.map((tag) => [tag.name, tag.id]));

    const remapped: number[] = [];
    for (const raw of sourceIds) {
      const name = nameByLocalId.get(Number(raw));
      if (!name) {
        continue;
      }
      let sharedId = idByName.get(name);
      if (sharedId === undefined) {
        const created = await createSharedInternalTag(
          { name, object_type: "asset", asset_folder_id: libraryId },
          { spaceId },
        );
        if (created?.id) {
          sharedId = created.id;
          idByName.set(name, sharedId);
          existing.push({ id: created.id, name });
        }
      }
      if (sharedId !== undefined) {
        remapped.push(sharedId);
      }
    }

    return remapped;
  };
};
