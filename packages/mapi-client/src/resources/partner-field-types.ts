import * as mapi from "../generated/mapi/sdk.gen";
import type {
  GetPartnerFieldTypeResponses,
  ListPartnerFieldTypesData,
  ListPartnerFieldTypesResponses,
  UpdatePartnerFieldTypeData,
  UpdatePartnerFieldTypeResponses,
} from "../generated/mapi/types.gen";
import type { ApiResponse, FetchOptions, MapiResourceDeps } from "../client";
import { buildCallOptions } from "./shared";

/** Field types (field plugins) of the authenticated user's partner. */
export function createPartnerFieldTypesResource<DefaultThrowOnError extends boolean = false>(
  deps: Omit<MapiResourceDeps<DefaultThrowOnError>, "spaceId">,
) {
  const { client, wrapRequest } = deps;

  return {
    list<ThrowOnError extends boolean = DefaultThrowOnError>(
      options: {
        query?: ListPartnerFieldTypesData["query"];
        signal?: AbortSignal;
        throwOnError?: ThrowOnError;
        fetchOptions?: FetchOptions;
      } = {},
    ): Promise<ApiResponse<ListPartnerFieldTypesResponses[200], ThrowOnError>> {
      const { query, signal, throwOnError, fetchOptions } = options;
      return wrapRequest<ListPartnerFieldTypesResponses[200], ThrowOnError>(
        () =>
          mapi.listPartnerFieldTypes({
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
    ): Promise<ApiResponse<GetPartnerFieldTypeResponses[200], ThrowOnError>> {
      const { signal, throwOnError, fetchOptions } = options;
      return wrapRequest<GetPartnerFieldTypeResponses[200], ThrowOnError>(
        () =>
          mapi.getPartnerFieldType({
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
        body: UpdatePartnerFieldTypeData["body"];
        query?: UpdatePartnerFieldTypeData["query"];
        signal?: AbortSignal;
        throwOnError?: ThrowOnError;
        fetchOptions?: FetchOptions;
      },
    ): Promise<ApiResponse<UpdatePartnerFieldTypeResponses[204], ThrowOnError>> {
      const { body, query, signal, throwOnError, fetchOptions } = options;
      return wrapRequest<UpdatePartnerFieldTypeResponses[204], ThrowOnError>(
        () =>
          mapi.updatePartnerFieldType({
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
