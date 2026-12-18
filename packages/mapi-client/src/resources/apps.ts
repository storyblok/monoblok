import * as mapi from "../generated/mapi/sdk.gen";
import type {
  GetAppData,
  GetAppResponses,
  ListAppsData,
  ListAppsResponses,
} from "../generated/mapi/types.gen";
import type { ApiResponse, FetchOptions, MapiResourceDeps } from "../client";
import { buildCallOptions } from "./shared";

/** Plugins (apps): the marketplace, and those the user, their org or partner owns. */
export function createAppsResource<DefaultThrowOnError extends boolean = false>(
  deps: Omit<MapiResourceDeps<DefaultThrowOnError>, "spaceId">,
) {
  const { client, wrapRequest } = deps;

  return {
    list<ThrowOnError extends boolean = DefaultThrowOnError>(
      options: {
        query?: ListAppsData["query"];
        signal?: AbortSignal;
        throwOnError?: ThrowOnError;
        fetchOptions?: FetchOptions;
      } = {},
    ): Promise<ApiResponse<ListAppsResponses[200], ThrowOnError>> {
      const { query, signal, throwOnError, fetchOptions } = options;
      return wrapRequest<ListAppsResponses[200], ThrowOnError>(
        () =>
          mapi.listApps({
            client,
            query,
            signal,
            ...buildCallOptions(client, throwOnError, fetchOptions),
          }),
        throwOnError,
      );
    },
    get<ThrowOnError extends boolean = DefaultThrowOnError>(
      idOrSlug: number | string,
      options: {
        query?: GetAppData["query"];
        signal?: AbortSignal;
        throwOnError?: ThrowOnError;
        fetchOptions?: FetchOptions;
      } = {},
    ): Promise<ApiResponse<GetAppResponses[200], ThrowOnError>> {
      const { query, signal, throwOnError, fetchOptions } = options;
      return wrapRequest<GetAppResponses[200], ThrowOnError>(
        () =>
          mapi.getApp({
            client,
            path: { id: idOrSlug },
            query,
            signal,
            ...buildCallOptions(client, throwOnError, fetchOptions),
          }),
        throwOnError,
      );
    },
  };
}
