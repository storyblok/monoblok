import * as mapi from "../generated/mapi/sdk.gen";
import type {
  GetFieldTypeResponses,
  ListFieldTypesData,
  ListFieldTypesResponses,
  UpdateFieldTypeData,
  UpdateFieldTypeResponses,
} from "../generated/mapi/types.gen";
import type { ApiResponse, FetchOptions, MapiResourceDeps } from "../client";
import { buildCallOptions } from "./shared";

/** Field types (field plugins) the authenticated user can access. */
export function createFieldTypesResource<DefaultThrowOnError extends boolean = false>(
  deps: Omit<MapiResourceDeps<DefaultThrowOnError>, "spaceId">,
) {
  const { client, wrapRequest } = deps;

  return {
    /** Lists public field types, the user's own, their partner's, and those of their spaces. */
    list<ThrowOnError extends boolean = DefaultThrowOnError>(
      options: {
        query?: ListFieldTypesData["query"];
        signal?: AbortSignal;
        throwOnError?: ThrowOnError;
        fetchOptions?: FetchOptions;
      } = {},
    ): Promise<ApiResponse<ListFieldTypesResponses[200], ThrowOnError>> {
      const { query, signal, throwOnError, fetchOptions } = options;
      return wrapRequest<ListFieldTypesResponses[200], ThrowOnError>(
        () =>
          mapi.listFieldTypes({
            client,
            query,
            signal,
            ...buildCallOptions(client, throwOnError, fetchOptions),
          }),
        throwOnError,
      );
    },
    /** Gets a field type by ID, or by its name, which is unique across Storyblok. */
    get<ThrowOnError extends boolean = DefaultThrowOnError>(
      idOrName: number | string,
      options: {
        signal?: AbortSignal;
        throwOnError?: ThrowOnError;
        fetchOptions?: FetchOptions;
      } = {},
    ): Promise<ApiResponse<GetFieldTypeResponses[200], ThrowOnError>> {
      const { signal, throwOnError, fetchOptions } = options;
      return wrapRequest<GetFieldTypeResponses[200], ThrowOnError>(
        () =>
          mapi.getFieldType({
            client,
            // The spec lists only the numeric ID.
            path: { id: idOrName as number },
            signal,
            ...buildCallOptions(client, throwOnError, fetchOptions),
          }),
        throwOnError,
      );
    },
    update<ThrowOnError extends boolean = DefaultThrowOnError>(
      fieldTypeId: number,
      options: {
        body: UpdateFieldTypeData["body"];
        query?: UpdateFieldTypeData["query"];
        signal?: AbortSignal;
        throwOnError?: ThrowOnError;
        fetchOptions?: FetchOptions;
      },
    ): Promise<ApiResponse<UpdateFieldTypeResponses[204], ThrowOnError>> {
      const { body, query, signal, throwOnError, fetchOptions } = options;
      return wrapRequest<UpdateFieldTypeResponses[204], ThrowOnError>(
        () =>
          mapi.updateFieldType({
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
