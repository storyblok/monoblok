import * as mapi from "../generated/mapi/sdk.gen";
import type { CreateDisclaimerData, CreateDisclaimerResponses } from "../generated/mapi/types.gen";
import type { ApiResponse, FetchOptions, MapiResourceDeps } from "../client";
import { buildCallOptions } from "./shared";

/** Disclaimers the authenticated user accepts for a space. */
export function createDisclaimersResource<DefaultThrowOnError extends boolean = false>(
  deps: Omit<MapiResourceDeps<DefaultThrowOnError>, "spaceId">,
) {
  const { client, wrapRequest } = deps;

  return {
    /** Accepts a disclaimer for the space in the body. Accepting it again changes nothing. */
    create<ThrowOnError extends boolean = DefaultThrowOnError>(options: {
      body: CreateDisclaimerData["body"];
      signal?: AbortSignal;
      throwOnError?: ThrowOnError;
      fetchOptions?: FetchOptions;
    }): Promise<ApiResponse<CreateDisclaimerResponses[200], ThrowOnError>> {
      const { body, signal, throwOnError, fetchOptions } = options;
      return wrapRequest<CreateDisclaimerResponses[200], ThrowOnError>(
        () =>
          mapi.createDisclaimer({
            client,
            body,
            signal,
            ...buildCallOptions(client, throwOnError, fetchOptions),
          }),
        throwOnError,
      );
    },
  };
}
