import * as mapi from "../generated/mapi/sdk.gen";
import type {
  CreateSpaceSharedAssetData,
  CreateSpaceSharedAssetResponses,
  ListSpaceSharedAssetsData,
  ListSpaceSharedAssetsResponses,
} from "../generated/mapi/types.gen";
import type { Asset, AssetUpdate } from "../generated/mapi/types-aliased.gen";
import type { ApiResponse, FetchOptions, MapiResourceDeps } from "../client";
import { runSignedUpload } from "./assets";
import { resolveSpaceId, type SpaceIdPathOverride } from "./shared";

/**
 * Query params accepted by `POST /v1/spaces/{space_id}/shared_assets` (the
 * sign call that starts an upload).
 *
 * Two behaviors of this endpoint are absent from the OpenAPI spec, so they are
 * modelled here: passing `id` re-signs an upload for an *existing* shared
 * asset (how `update()` replaces a file in place), and `asset_folder_id` may
 * then be omitted because the folder is taken from that asset. Every other
 * field stays as the spec defines it.
 */
type SignSharedAssetQuery = Omit<CreateSpaceSharedAssetData["query"], "asset_folder_id"> & {
  asset_folder_id?: number;
  id?: number;
};

/**
 * Fields for initiating a shared (org-level) asset upload. Mirrors the local
 * asset upload request; `short_filename` maps to the server's `filename`.
 */
export type SharedAssetUploadRequest = {
  /** The desired filename for the asset (e.g. `"hero.png"`). */
  short_filename: string;
} & Partial<Omit<SignSharedAssetQuery, "filename">>;

/** Input for `create()`. Combines upload fields with writable metadata. */
export type SharedAssetCreate = AssetUpdate & SharedAssetUploadRequest;

export type SharedAssetListQuery = NonNullable<ListSpaceSharedAssetsData["query"]>;

/**
 * Return shape of `list()`.
 *
 * The list endpoint serializes rows with MAPI's `IndexAsset` serializer, which
 * is NOT identical to the `ShowAsset` (= `Asset`) shape returned by `get()`.
 * As in `ListAssetsResult` (see `./assets`), list rows are deliberately
 * surfaced as `Asset` so consumers work against a single asset type.
 */
export type SharedAssetListResponse = Omit<ListSpaceSharedAssetsResponses[200], "assets"> & {
  assets: Array<Asset>;
};

/**
 * Shared (organization-level) assets. The active space must have read
 * (list/get) or write (create/update/delete) access to the library.
 */
export function createSharedAssetsResource<DefaultThrowOnError extends boolean = false>(
  deps: MapiResourceDeps<DefaultThrowOnError>,
) {
  const { client, spaceId, wrapRequest } = deps;
  const getSpaceId = (path?: SpaceIdPathOverride["path"]) => resolveSpaceId(spaceId, path);
  const kyOpts = (fetchOptions?: FetchOptions) =>
    fetchOptions ? { kyOptions: { ...client.getConfig().kyOptions, ...fetchOptions } } : {};
  const maybeThrow = (throwOnError?: boolean) =>
    throwOnError === undefined ? {} : { throwOnError };
  /** Narrows a widened sign query back to the generated (stricter) query type. See `SignSharedAssetQuery`. */
  const signQuery = (query: SignSharedAssetQuery) => query as CreateSpaceSharedAssetData["query"];
  type KyOpts = ReturnType<typeof kyOpts>;
  const sign = async (
    query: SignSharedAssetQuery,
    space_id: number,
    signal: AbortSignal | undefined,
    opts: KyOpts,
  ) =>
    (
      await wrapRequest<CreateSpaceSharedAssetResponses[200], true>(
        () =>
          mapi.createSpaceSharedAsset({
            client,
            path: { space_id },
            query: signQuery(query),
            signal,
            throwOnError: true,
            ...opts,
          }),
        true,
      )
    ).data;
  const finish = (id: number, space_id: number, signal: AbortSignal | undefined, opts: KyOpts) =>
    wrapRequest<unknown, true>(
      () =>
        mapi.finishSpaceSharedAssetUpload({
          client,
          path: { space_id, id },
          signal,
          throwOnError: true,
          ...opts,
        }),
      true,
    );

  return {
    list<ThrowOnError extends boolean = false>(
      options: {
        query?: SharedAssetListQuery;
        signal?: AbortSignal;
        throwOnError?: ThrowOnError;
        fetchOptions?: FetchOptions;
      } & SpaceIdPathOverride = {},
    ): Promise<ApiResponse<SharedAssetListResponse, ThrowOnError>> {
      const { query, signal, path, throwOnError, fetchOptions } = options;
      return wrapRequest<SharedAssetListResponse, ThrowOnError>(
        () =>
          mapi.listSpaceSharedAssets({
            client,
            path: { space_id: getSpaceId(path) },
            query: query && { ...query },
            signal,
            ...maybeThrow(throwOnError),
            ...kyOpts(fetchOptions),
          }),
        throwOnError,
      );
    },
    get<ThrowOnError extends boolean = false>(
      assetId: number,
      options: {
        signal?: AbortSignal;
        throwOnError?: ThrowOnError;
        fetchOptions?: FetchOptions;
      } & SpaceIdPathOverride = {},
    ): Promise<ApiResponse<Asset, ThrowOnError>> {
      const { signal, path, throwOnError, fetchOptions } = options;
      return wrapRequest<Asset, ThrowOnError>(
        () =>
          mapi.getSpaceSharedAsset({
            client,
            path: { space_id: getSpaceId(path), id: assetId },
            signal,
            ...maybeThrow(throwOnError),
            ...kyOpts(fetchOptions),
          }),
        throwOnError,
      );
    },
    /** Uploads a file to a shared library (sign → S3 → finish_upload → get). */
    async upload(
      options: {
        body: SharedAssetUploadRequest;
        file: Blob | ArrayBuffer;
        signal?: AbortSignal;
        fetchOptions?: FetchOptions;
      } & SpaceIdPathOverride,
    ): Promise<Asset> {
      const { body, file, signal, path, fetchOptions } = options;
      const { short_filename, ...rest } = body;
      const resolvedSpaceId = getSpaceId(path);
      const opts = kyOpts(fetchOptions);

      const assetId = await runSignedUpload({
        sign: () => sign({ filename: short_filename, ...rest }, resolvedSpaceId, signal, opts),
        finish: (id) => finish(id, resolvedSpaceId, signal, opts),
        file,
        filename: short_filename,
      });

      const getResult = await wrapRequest<Asset, true>(
        () =>
          mapi.getSpaceSharedAsset({
            client,
            path: { space_id: resolvedSpaceId, id: assetId },
            signal,
            throwOnError: true,
            ...opts,
          }),
        true,
      );
      return getResult.data;
    },
    /** Creates a shared asset (upload + metadata). Returns the resulting `Asset`. */
    async create(
      options: {
        body: SharedAssetCreate;
        file: Blob | ArrayBuffer;
        signal?: AbortSignal;
        fetchOptions?: FetchOptions;
      } & SpaceIdPathOverride,
    ): Promise<Asset> {
      const { body, file, signal, path, fetchOptions } = options;
      const resolvedSpaceId = getSpaceId(path);
      const opts = kyOpts(fetchOptions);

      const asset = await this.upload({
        body: {
          short_filename: body.short_filename,
          asset_folder_id: body.asset_folder_id,
          is_private: body.is_private,
        },
        file,
        signal,
        path: { space_id: resolvedSpaceId },
        fetchOptions,
      });

      const { short_filename, asset_folder_id, is_private, size, validate_upload, ...metadata } =
        body;
      const hasMetadata = Object.values(metadata).some((v) => v !== undefined && v !== null);
      if (hasMetadata) {
        await wrapRequest<void, true>(
          () =>
            mapi.updateSpaceSharedAsset({
              client,
              path: { space_id: resolvedSpaceId, id: asset.id },
              body: { asset: { ...metadata, asset_folder_id } },
              signal,
              throwOnError: true,
              ...opts,
            }),
          true,
        );
        const updated = await wrapRequest<Asset, true>(
          () =>
            mapi.getSpaceSharedAsset({
              client,
              path: { space_id: resolvedSpaceId, id: asset.id },
              signal,
              throwOnError: true,
              ...opts,
            }),
          true,
        );
        return updated.data;
      }
      return asset;
    },
    /**
     * Updates a shared asset's metadata and, when `file` is given, replaces its file in
     * place, keeping its id and URL. Metadata is updated first, so a rejected update leaves
     * the file untouched.
     */
    async update(
      assetId: number,
      options: (
        | { body: { asset: AssetUpdate }; file?: undefined }
        | { body: { asset: AssetUpdate; short_filename: string }; file: Blob | ArrayBuffer }
      ) & { signal?: AbortSignal; fetchOptions?: FetchOptions } & SpaceIdPathOverride,
    ): Promise<void> {
      const { body, file, signal, path, fetchOptions } = options;
      const resolvedSpaceId = getSpaceId(path);
      const opts = kyOpts(fetchOptions);
      const updateMetadata = (metadata: { asset: AssetUpdate }) =>
        wrapRequest<void, true>(
          () =>
            mapi.updateSpaceSharedAsset({
              client,
              path: { space_id: resolvedSpaceId, id: assetId },
              body: metadata,
              signal,
              throwOnError: true,
              ...opts,
            }),
          true,
        );

      if (file === undefined) {
        await updateMetadata(body);
        return;
      }

      const { short_filename, ...assetBody } = body as {
        short_filename: string;
        asset: AssetUpdate;
      };
      if (assetBody.asset && Object.keys(assetBody.asset).length > 0) {
        await updateMetadata(assetBody);
      }
      // A replacement is uploaded publicly readable unless the sign call says otherwise.
      const isPrivate =
        assetBody.asset?.is_private ??
        (
          await wrapRequest<Asset, true>(
            () =>
              mapi.getSpaceSharedAsset({
                client,
                path: { space_id: resolvedSpaceId, id: assetId },
                signal,
                throwOnError: true,
                ...opts,
              }),
            true,
          )
        ).data.is_private;
      await runSignedUpload({
        sign: () =>
          sign(
            { filename: short_filename, id: assetId, is_private: isPrivate ?? undefined },
            resolvedSpaceId,
            signal,
            opts,
          ),
        finish: (id) => finish(id, resolvedSpaceId, signal, opts),
        file,
        filename: short_filename,
        replacingAssetId: assetId,
      });
    },
    delete<ThrowOnError extends boolean = false>(
      assetId: number,
      options: {
        signal?: AbortSignal;
        throwOnError?: ThrowOnError;
        fetchOptions?: FetchOptions;
      } & SpaceIdPathOverride = {},
    ): Promise<ApiResponse<Asset, ThrowOnError>> {
      const { signal, path, throwOnError, fetchOptions } = options;
      return wrapRequest<Asset, ThrowOnError>(
        () =>
          mapi.deleteSpaceSharedAsset({
            client,
            path: { space_id: getSpaceId(path), id: assetId },
            signal,
            ...maybeThrow(throwOnError),
            ...kyOpts(fetchOptions),
          }),
        throwOnError,
      );
    },
  };
}
