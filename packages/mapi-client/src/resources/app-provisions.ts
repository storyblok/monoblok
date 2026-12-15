import * as mapi from "../generated/mapi/sdk.gen";
import type {
  CreateAppProvisionData,
  CreateAppProvisionResponses,
  DeleteAppProvisionResponses,
  GetAppProvisionResponses,
  ListAppProvisionsResponses,
  UpdateAppProvisionData,
  UpdateAppProvisionResponses,
} from "../generated/mapi/types.gen";
import type { ApiResponse, FetchOptions, MapiResourceDeps } from "../client";
import { buildCallOptions, resolveSpaceId, type SpaceIdPathOverride } from "./shared";

/** Plugins (apps) installed in a space. A provision is addressed by the ID of its app. */
export function createAppProvisionsResource<DefaultThrowOnError extends boolean = false>(
  deps: MapiResourceDeps<DefaultThrowOnError>,
) {
  const { client, spaceId, wrapRequest } = deps;
  const getSpaceId = (path?: SpaceIdPathOverride["path"]) => resolveSpaceId(spaceId, path);

  return {
    list<ThrowOnError extends boolean = DefaultThrowOnError>(
      options: {
        signal?: AbortSignal;
        throwOnError?: ThrowOnError;
        fetchOptions?: FetchOptions;
      } & SpaceIdPathOverride = {},
    ): Promise<ApiResponse<ListAppProvisionsResponses[200], ThrowOnError>> {
      const { signal, path, throwOnError, fetchOptions } = options;
      const resolvedSpaceId = getSpaceId(path);
      return wrapRequest<ListAppProvisionsResponses[200], ThrowOnError>(
        () =>
          mapi.listAppProvisions({
            client,
            path: { space_id: resolvedSpaceId },
            signal,
            ...buildCallOptions(client, throwOnError, fetchOptions),
          }),
        throwOnError,
      );
    },
    get<ThrowOnError extends boolean = DefaultThrowOnError>(
      appId: number,
      options: {
        signal?: AbortSignal;
        throwOnError?: ThrowOnError;
        fetchOptions?: FetchOptions;
      } & SpaceIdPathOverride = {},
    ): Promise<ApiResponse<GetAppProvisionResponses[200], ThrowOnError>> {
      const { signal, path, throwOnError, fetchOptions } = options;
      const resolvedSpaceId = getSpaceId(path);
      return wrapRequest<GetAppProvisionResponses[200], ThrowOnError>(
        () =>
          mapi.getAppProvision({
            client,
            path: { space_id: resolvedSpaceId, id: appId },
            signal,
            ...buildCallOptions(client, throwOnError, fetchOptions),
          }),
        throwOnError,
      );
    },
    /** Installs an app in the space. Installing an installed app returns its existing provision. */
    install<ThrowOnError extends boolean = DefaultThrowOnError>(
      options: {
        body: CreateAppProvisionData["body"];
        signal?: AbortSignal;
        throwOnError?: ThrowOnError;
        fetchOptions?: FetchOptions;
      } & SpaceIdPathOverride,
    ): Promise<ApiResponse<CreateAppProvisionResponses[201], ThrowOnError>> {
      const { body, signal, path, throwOnError, fetchOptions } = options;
      const resolvedSpaceId = getSpaceId(path);
      return wrapRequest<CreateAppProvisionResponses[201], ThrowOnError>(
        () =>
          mapi.createAppProvision({
            client,
            path: { space_id: resolvedSpaceId },
            body,
            signal,
            ...buildCallOptions(client, throwOnError, fetchOptions),
          }),
        throwOnError,
      );
    },
    update<ThrowOnError extends boolean = DefaultThrowOnError>(
      appId: number,
      options: {
        body: UpdateAppProvisionData["body"];
        signal?: AbortSignal;
        throwOnError?: ThrowOnError;
        fetchOptions?: FetchOptions;
      } & SpaceIdPathOverride,
    ): Promise<ApiResponse<UpdateAppProvisionResponses[200], ThrowOnError>> {
      const { body, signal, path, throwOnError, fetchOptions } = options;
      const resolvedSpaceId = getSpaceId(path);
      return wrapRequest<UpdateAppProvisionResponses[200], ThrowOnError>(
        () =>
          mapi.updateAppProvision({
            client,
            path: { space_id: resolvedSpaceId, id: appId },
            body,
            signal,
            ...buildCallOptions(client, throwOnError, fetchOptions),
          }),
        throwOnError,
      );
    },
    uninstall<ThrowOnError extends boolean = DefaultThrowOnError>(
      appId: number,
      options: {
        signal?: AbortSignal;
        throwOnError?: ThrowOnError;
        fetchOptions?: FetchOptions;
      } & SpaceIdPathOverride = {},
    ): Promise<ApiResponse<DeleteAppProvisionResponses[204], ThrowOnError>> {
      const { signal, path, throwOnError, fetchOptions } = options;
      const resolvedSpaceId = getSpaceId(path);
      return wrapRequest<DeleteAppProvisionResponses[204], ThrowOnError>(
        () =>
          mapi.deleteAppProvision({
            client,
            path: { space_id: resolvedSpaceId, id: appId },
            signal,
            ...buildCallOptions(client, throwOnError, fetchOptions),
          }),
        throwOnError,
      );
    },
  };
}
