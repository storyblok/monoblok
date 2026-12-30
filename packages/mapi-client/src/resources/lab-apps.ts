import * as mapi from "../generated/mapi/sdk.gen";
import type { ListLabAppsResponses } from "../generated/mapi/types.gen";
import type { ApiResponse, FetchOptions, MapiResourceDeps } from "../client";
import { buildCallOptions, resolveSpaceId, type SpaceIdPathOverride } from "./shared";

/** Experimental Storyblok Lab apps available to a space. */
export function createLabAppsResource<DefaultThrowOnError extends boolean = false>(
  deps: MapiResourceDeps<DefaultThrowOnError>,
) {
  const { client, spaceId, wrapRequest } = deps;
  const getSpaceId = (path?: SpaceIdPathOverride["path"]) => resolveSpaceId(spaceId, path);

  return {
    /** A space in an organization only gets the lab apps its organization enabled. */
    list<ThrowOnError extends boolean = DefaultThrowOnError>(
      options: {
        signal?: AbortSignal;
        throwOnError?: ThrowOnError;
        fetchOptions?: FetchOptions;
      } & SpaceIdPathOverride = {},
    ): Promise<ApiResponse<ListLabAppsResponses[200], ThrowOnError>> {
      const { signal, path, throwOnError, fetchOptions } = options;
      const resolvedSpaceId = getSpaceId(path);
      return wrapRequest<ListLabAppsResponses[200], ThrowOnError>(
        () =>
          mapi.listLabApps({
            client,
            path: { space_id: resolvedSpaceId },
            signal,
            ...buildCallOptions(client, throwOnError, fetchOptions),
          }),
        throwOnError,
      );
    },
  };
}
