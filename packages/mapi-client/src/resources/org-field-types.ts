import * as mapi from "../generated/mapi/sdk.gen";
import type {
  GetOrgFieldTypeResponses,
  ListOrgFieldTypesData,
  ListOrgFieldTypesResponses,
  UpdateOrgFieldTypeData,
  UpdateOrgFieldTypeResponses,
} from "../generated/mapi/types.gen";
import type { ApiResponse, FetchOptions, MapiResourceDeps } from "../client";
import { buildCallOptions } from "./shared";

/**
 * Field types (field plugins) of the authenticated user's organization. Requires the owner or
 * admin organization role.
 */
export function createOrgFieldTypesResource<DefaultThrowOnError extends boolean = false>(
  deps: Omit<MapiResourceDeps<DefaultThrowOnError>, "spaceId">,
) {
  const { client, wrapRequest } = deps;

  return {
    list<ThrowOnError extends boolean = DefaultThrowOnError>(
      options: {
        query?: ListOrgFieldTypesData["query"];
        signal?: AbortSignal;
        throwOnError?: ThrowOnError;
        fetchOptions?: FetchOptions;
      } = {},
    ): Promise<ApiResponse<ListOrgFieldTypesResponses[200], ThrowOnError>> {
      const { query, signal, throwOnError, fetchOptions } = options;
      return wrapRequest<ListOrgFieldTypesResponses[200], ThrowOnError>(
        () =>
          mapi.listOrgFieldTypes({
            client,
            query,
            signal,
            ...buildCallOptions(client, throwOnError, fetchOptions),
          }),
        throwOnError,
      );
    },
    get<ThrowOnError extends boolean = DefaultThrowOnError>(
      fieldTypeId: number,
      options: {
        signal?: AbortSignal;
        throwOnError?: ThrowOnError;
        fetchOptions?: FetchOptions;
      } = {},
    ): Promise<ApiResponse<GetOrgFieldTypeResponses[200], ThrowOnError>> {
      const { signal, throwOnError, fetchOptions } = options;
      return wrapRequest<GetOrgFieldTypeResponses[200], ThrowOnError>(
        () =>
          mapi.getOrgFieldType({
            client,
            path: { id: fieldTypeId },
            signal,
            ...buildCallOptions(client, throwOnError, fetchOptions),
          }),
        throwOnError,
      );
    },
    update<ThrowOnError extends boolean = DefaultThrowOnError>(
      fieldTypeId: number,
      options: {
        body: UpdateOrgFieldTypeData["body"];
        query?: UpdateOrgFieldTypeData["query"];
        signal?: AbortSignal;
        throwOnError?: ThrowOnError;
        fetchOptions?: FetchOptions;
      },
    ): Promise<ApiResponse<UpdateOrgFieldTypeResponses[204], ThrowOnError>> {
      const { body, query, signal, throwOnError, fetchOptions } = options;
      return wrapRequest<UpdateOrgFieldTypeResponses[204], ThrowOnError>(
        () =>
          mapi.updateOrgFieldType({
            client,
            path: { id: fieldTypeId },
            body,
            query,
            signal,
            ...buildCallOptions(client, throwOnError, fetchOptions),
          }),
        throwOnError,
      );
    },
  };
}
