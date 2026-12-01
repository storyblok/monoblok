import type { Client, ResolvedRequestOptions } from "./generated/mapi/client";
import type { Middleware } from "./generated/mapi/client/utils.gen";
import { createClient, createConfig } from "./generated/mapi/client";
import { getManagementBaseUrl, getRegion } from "@storyblok/region-helper";
import type { Region } from "@storyblok/region-helper";
import ky from "ky";
import type {
  AfterResponseHook,
  BeforeRequestHook,
  Input,
  KyInstance,
  Options,
  RetryOptions,
} from "ky";
import type { Block } from "./generated/types/block";
import { ClientError } from "./error";
import type { RateLimitConfig } from "./utils/rate-limit";
import { createThrottleManager } from "./utils/rate-limit";
import { querySerializer } from "./utils/query-serializer";
import { createAssetFoldersResource } from "./resources/asset-folders";
import { createAssetsResource } from "./resources/assets";
import { createComponentFoldersResource } from "./resources/component-folders";
import { createComponentsResource } from "./resources/components";
import { createDatasourceEntriesResource } from "./resources/datasource-entries";
import { createDatasourcesResource } from "./resources/datasources";
import { createExperimentsResource } from "./resources/experiments";
import { createInternalTagsResource } from "./resources/internal-tags";
import { createOrgsResource } from "./resources/orgs";
import { createPresetsResource } from "./resources/presets";
import { createReleasesResource } from "./resources/releases";
import { createSharedAssetFoldersResource } from "./resources/shared-asset-folders";
import { createSharedAssetsResource } from "./resources/shared-assets";
import { createSharedInternalTagsResource } from "./resources/shared-internal-tags";
import { createSpaceRolesResource } from "./resources/space-roles";
import { createSpacesResource } from "./resources/spaces";
import { createStrataResource } from "./resources/strata";
import { createStoriesResource } from "./resources/stories";
import { createUsersResource } from "./resources/users";
import { createWebhooksResource } from "./resources/webhooks";
import { createWorkflowStagesResource } from "./resources/workflow-stages";
import { createWorkflowsResource } from "./resources/workflows";

// ---------------------------------------------------------------------------
// Client types (co-located with runtime)
// ---------------------------------------------------------------------------

export type ApiResponse<T, ThrowOnError extends boolean = false> = ThrowOnError extends true
  ? { data: T; error?: never; response: Response; request: Request }
  :
      | { data: T; error: undefined; response: Response; request: Request }
      | { data: undefined; error: ClientError; response: Response; request: Request };

export interface RequestConfigOverrides {
  throwOnError?: boolean;
}

/**
 * Arbitrary options forwarded to the underlying `fetch()` call.
 *
 * Standard `RequestInit` properties (`cache`, `credentials`, `mode`, …) and
 * non-standard, vendor-specific properties (Next.js `next`, Cloudflare `cf`, …)
 * are both supported.
 *
 * @example
 * ```ts
 * client.stories.get(123, {
 *   fetchOptions: {
 *     cache: 'no-store',
 *     next: { revalidate: 60 },
 *   },
 * })
 * ```
 */
export type FetchOptions = Record<string, unknown>;

export interface HttpRequestOptions {
  query?: Record<string, unknown>;
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  throwOnError?: RequestConfigOverrides["throwOnError"];
  fetchOptions?: FetchOptions;
}

/**
 * Dependencies injected into every resource factory.
 */
export interface MapiResourceDeps<DefaultThrowOnError extends boolean = false> {
  client: Client;
  spaceId?: number;
  wrapRequest: <TData, ThrowOnError extends boolean = DefaultThrowOnError>(
    fn: () => Promise<unknown>,
    throwOnError?: ThrowOnError,
  ) => Promise<ApiResponse<TData, ThrowOnError>>;
}

export interface TokenProviderContext {
  /**
   * Set when the API rejected this token: it answered a request carrying it with
   * `401` and the bare message `Unauthorized`. A 401 that names another cause, such as
   * a space requiring 2FA, is returned to the caller without asking the provider.
   * Return a different token to retry that request once with it, e.g. after renewing
   * an expired or rotated token, or return the same one to fail the request.
   */
  rejectedToken?: string;
}

/**
 * A credential, or a function resolving one per request.
 *
 * Pass a function for credentials that expire: it is called before every request,
 * so a token refreshed mid-run is picked up without recreating the client. It is
 * called again with the rejected token when the API rejects it.
 */
export type TokenProvider = string | ((context: TokenProviderContext) => string | Promise<string>);

type TokenConfig =
  | {
      /** Personal access token for authentication, or a function resolving one. */
      personalAccessToken: TokenProvider;
      oauthToken?: never;
    }
  | {
      personalAccessToken?: never;
      /** OAuth bearer token for authentication, or a function resolving one. */
      oauthToken: TokenProvider;
    }
  | {
      personalAccessToken?: undefined;
      oauthToken?: undefined;
    };

export type ManagementApiClientConfig<ThrowOnError extends boolean = false> = TokenConfig & {
  /**
   * The Storyblok space ID. Used as the default for space-scoped endpoints.
   * You can also override it per request via `path.space_id`; requests still
   * go to the client's region.
   */
  spaceId?: number;
  /**
   * Storyblok region. Determines the base URL.
   * @default the region `spaceId` encodes, else 'eu'. A Chinese space ID might
   * resolve to 'eu', so pass 'cn' for a space in China.
   */
  region?: Region;
  /**
   * Override the base URL entirely (e.g. for testing).
   */
  baseUrl?: string;
  /**
   * Additional request headers.
   */
  headers?: Record<string, string>;
  /**
   * Throw on HTTP errors instead of returning them.
   * @default false
   */
  throwOnError?: ThrowOnError;
  /**
   * Retry configuration for failed requests.
   */
  retry?: RetryOptions;
  /**
   * Request timeout in milliseconds.
   * @default 30_000
   */
  timeout?: number;
  /**
   * Preventive rate limiting to avoid hitting the Storyblok Management API rate limits.
   *
   * - `undefined` (default): single bucket at 6 requests per second.
   * - `number`: fixed requests per second.
   * - `false`: disable rate limiting entirely.
   * - `RateLimitConfig`: `requestsPerSecond`, `adaptive` (back off on 429 and
   *   recover on success, on by default) and `limiter` (replace the in-memory
   *   limiter with one shared across instances).
   */
  rateLimit?: RateLimitConfig | number | false;
};

// ---------------------------------------------------------------------------
// Client factory
// ---------------------------------------------------------------------------

// The API answers every token it cannot accept (unknown, expired, revoked) with this exact
// message. Other 401s name a cause the token does not fix, e.g. a space that requires 2FA
// or a pending password reset, and renewing for them would rotate the token for nothing.
const REJECTED_CREDENTIAL_MESSAGE = "Unauthorized";

const rejectsCredential = async (response: Response): Promise<boolean> => {
  try {
    const body: unknown = await response.json();
    return (
      typeof body === "object" &&
      body !== null &&
      "error" in body &&
      body.error === REJECTED_CREDENTIAL_MESSAGE
    );
  } catch {
    return false;
  }
};

/** ky's own default when `retry` sets no `limit`. */
const DEFAULT_KY_RETRY_LIMIT = 2;

const asBearer = (token: string): string =>
  token.startsWith("Bearer ") ? token : `Bearer ${token}`;

type Credential = { token: TokenProvider; toHeader: (token: string) => string };

function getCredential(config: ManagementApiClientConfig<boolean>): Credential | undefined {
  if (config.personalAccessToken) {
    return { token: config.personalAccessToken, toHeader: (token) => token };
  }
  if (config.oauthToken) {
    return { token: config.oauthToken, toHeader: asBearer };
  }
  return undefined;
}

let hasWarnedAboutMaxConcurrency = false;

/**
 * TypeScript misses the removed 0.x option in a config built before the call, and JavaScript
 * always does, so it would otherwise be ignored without a trace. Warns once per process.
 * @todo(next-major): Remove this warning.
 */
const warnIfMaxConcurrencyIsSet = (rateLimit: unknown): void => {
  if (
    hasWarnedAboutMaxConcurrency ||
    typeof rateLimit !== "object" ||
    rateLimit === null ||
    !("maxConcurrency" in rateLimit)
  ) {
    return;
  }
  hasWarnedAboutMaxConcurrency = true;
  console.warn(
    "[storyblok/management-api-client] The `rateLimit.maxConcurrency` option was removed in " +
      "1.0.0 and is ignored. It was a per-second rate, not a cap on requests in flight; set " +
      "`rateLimit.requestsPerSecond` instead.",
  );
};

const createManagementApiClientBase = <DefaultThrowOnError extends boolean = false>(
  config: ManagementApiClientConfig<DefaultThrowOnError>,
): {
  deps: MapiResourceDeps<DefaultThrowOnError>;
  resources: Omit<ReturnType<typeof buildResources<DefaultThrowOnError>>, never>;
} => {
  warnIfMaxConcurrencyIsSet(config.rateLimit);
  const {
    spaceId,
    region = (spaceId === undefined ? undefined : getRegion(spaceId)) ?? "eu",
    baseUrl,
    headers = {},
    throwOnError = false,
    retry = {
      limit: 12,
      backoffLimit: 20_000,
      methods: ["get", "post", "put", "delete", "patch", "head", "options", "trace"],
      statusCodes: [429],
    },
    timeout = 30_000,
    rateLimit,
  } = config;

  const throttleManager = createThrottleManager(rateLimit ?? {});
  const credential = getCredential(config);
  const authHeader =
    typeof credential?.token === "string" ? credential.toHeader(credential.token) : undefined;
  const resolveToken = typeof credential?.token === "function" ? credential.token : undefined;

  // A function-valued credential is resolved per request, not once at construction: OAuth
  // access tokens expire mid-run. It runs after admission, since a request can wait in the
  // rate-limit queue for longer than the token it would otherwise carry stays valid.
  // The hook runs inside the HTTP layer's retry loop, which would otherwise retry a failed
  // credential resolution, e.g. a dead OAuth session, as if it were a network error.
  const credentialFailures = new WeakSet<object>();
  const callTokenProvider = async (context: TokenProviderContext): Promise<string | undefined> => {
    try {
      return await resolveToken?.(context);
    } catch (error) {
      if (error instanceof Error) {
        credentialFailures.add(error);
      }
      throw error;
    }
  };

  // Every attempt of one call, retries included, shares its state.
  type CallState = {
    sentToken?: string;
    renewedToken?: string;
    askedForRenewal?: boolean;
    retriedWithRenewedToken?: boolean;
  };

  const toCredentialHeader = (token: string): string => {
    if (typeof token !== "string") {
      const error = new TypeError("The token provider must return a string.");
      credentialFailures.add(error);
      throw error;
    }
    return credential ? credential.toHeader(token) : token;
  };

  const applyResolvedToken =
    (state: CallState): BeforeRequestHook =>
    async (request) => {
      try {
        const token = state.renewedToken ?? (await callTokenProvider({}));
        state.renewedToken = undefined;
        if (token && credential) {
          request.headers.set("Authorization", toCredentialHeader(token));
          state.sentToken = token;
        }
      } catch (error) {
        await throttleManager.abandon(request);
        throw error;
      }
    };

  // A token can be revoked before it expires, e.g. when another process rotates it, so
  // a 401 gives the provider one chance to hand out a different token. This runs after
  // the attempt's timeout has stopped and the retry is admitted in `beforeRequest`, so
  // neither waiting for a renewal nor for admission can time the request out.
  const retryWithRenewedToken =
    (state: CallState): AfterResponseHook =>
    async (_request, _options, response) => {
      const rejectedToken = state.sentToken;
      if (
        response.status !== 401 ||
        !rejectedToken ||
        state.askedForRenewal ||
        !(await rejectsCredential(response))
      ) {
        return;
      }
      state.askedForRenewal = true;
      const renewedToken = await callTokenProvider({ rejectedToken });
      if (!renewedToken || renewedToken === rejectedToken) {
        return;
      }
      state.renewedToken = renewedToken;
      state.retriedWithRenewedToken = true;
      return ky.retry({ delay: 0, code: "TOKEN_RENEWED" });
    };

  // Applied per call rather than as client options, so `fetchOptions` that replace `retry`
  // or `hooks` for one request keep the token handling.
  const withTokenProvider = (options: Options = {}): Options => {
    const state: CallState = {};
    const retry: RetryOptions =
      typeof options.retry === "number" ? { limit: options.retry } : (options.retry ?? {});
    const failureRetryLimit = retry.limit ?? DEFAULT_KY_RETRY_LIMIT;
    const hooks = options.hooks ?? {};
    return {
      ...options,
      hooks: {
        ...hooks,
        beforeRequest: [...(hooks.beforeRequest ?? []), applyResolvedToken(state)],
        afterResponse: [retryWithRenewedToken(state), ...(hooks.afterResponse ?? [])],
      },
      retry: {
        ...retry,
        // The renewal retry must not depend on, or use up, the retries configured for failures.
        limit: failureRetryLimit + 1,
        shouldRetry: (retryState) => {
          const failureRetries = retryState.retryCount - (state.retriedWithRenewedToken ? 1 : 0);
          return credentialFailures.has(retryState.error) || failureRetries > failureRetryLimit
            ? false
            : retry.shouldRetry?.(retryState);
        },
      },
    };
  };

  const kyWithTokenProvider: KyInstance = Object.assign(
    (input: Input, options?: Options) => ky(input, withTokenProvider(options)),
    ky,
  );

  const client: Client = createClient(
    createConfig({
      baseUrl: baseUrl || getManagementBaseUrl(region),
      headers: {
        ...(authHeader ? { Authorization: authHeader } : {}),
        ...headers,
      },
      // Default serializer throws on nested objects; MAPI needs `filter_query`
      // serialized as a nested hash (`filter_query[field][op]=value`).
      querySerializer,
      throwOnError,
      ...(resolveToken ? { ky: kyWithTokenProvider } : {}),
      kyOptions: {
        throwHttpErrors: true,
        timeout,
        // Admission waits here, before ky starts the timeout clock: a queue
        // longer than `timeout` must delay requests, not fail them.
        hooks: { beforeRequest: [throttleManager.beforeRequest] },
        retry,
        // `globalThis.fetch` is read per call so a fetch swapped in after the
        // client was created still applies.
        fetch: throttleManager.wrapFetch((input, init) => globalThis.fetch(input, init)),
      },
    }),
  );

  client.interceptors.error.use(
    (
      error: unknown,
      response: Response | undefined,
      _request: Request | undefined,
      options: ResolvedRequestOptions,
    ) => {
      if (!response) {
        // A transport failure only ever reaches the interceptor through the generated
        // client's outer catch, which — unlike the HTTP-error path below — passes the
        // options as given to this call, not merged with the client-level default. A
        // call that relies on that default rather than overriding `throwOnError` itself
        // would otherwise read as `undefined` here regardless of the effective value.
        if (options.throwOnError ?? throwOnError) {
          // No HTTP answer at all — a timeout, an abort, a DNS failure. This rejects as-is
          // rather than being wrapped, so its name, message, and `instanceof` checks (e.g.
          // `AbortError`) survive.
          return error;
        }

        // Without `throwOnError` this resolves as `result.error`, which `ApiResponse`
        // types as `ClientError`. Wrap it here to keep that contract accurate — unlike the
        // rejection path, callers can't narrow a resolved value by `instanceof` before
        // touching it, so it has to already be the declared shape. The original error
        // stays reachable via `cause`.
        return new ClientError("API request failed", {
          status: 0,
          statusText: "",
          data: undefined,
          cause: error,
        });
      }

      return new ClientError(response.statusText || "API request failed", {
        status: response.status,
        statusText: response.statusText,
        data: error,
      });
    },
  );

  /**
   * Builds a placeholder `Request` for a call that never got far enough to produce one
   * — a malformed `baseUrl` fails here too, in which case a request pointing nowhere in
   * particular still beats losing `result.error`, which carries the original, more
   * useful message (including the full attempted request URL).
   */
  const createFallbackRequest = (): Request => {
    try {
      return new Request(baseUrl || getManagementBaseUrl(region));
    } catch {
      return new Request("about:blank");
    }
  };

  async function wrapRequest<TData, CurrentThrowOnError extends boolean = DefaultThrowOnError>(
    fn: () => Promise<unknown>,
    _throwOnError?: CurrentThrowOnError,
  ): Promise<ApiResponse<TData, CurrentThrowOnError>> {
    const result = (await fn()) as ApiResponse<TData, CurrentThrowOnError>;
    const response = result.response ?? Response.error();
    const request = result.request ?? createFallbackRequest();

    return { ...result, response, request };
  }

  const deps: MapiResourceDeps<DefaultThrowOnError> = { client, spaceId, wrapRequest };
  return { deps, resources: buildResources(deps, client) };
};

function buildResources<DefaultThrowOnError extends boolean = false>(
  deps: MapiResourceDeps<DefaultThrowOnError>,
  client: Client,
) {
  /**
   * Escape hatch: send a GET request to any MAPI endpoint not yet wrapped
   * in a dedicated resource method.
   */
  const httpGet = <TData = unknown>(
    path: string,
    options: HttpRequestOptions = {},
  ): Promise<ApiResponse<TData, DefaultThrowOnError>> => {
    const { fetchOptions, ...rest } = options;
    return deps.wrapRequest<TData>(() =>
      client.get({
        url: path,
        ...rest,
        ...(fetchOptions
          ? { kyOptions: { ...client.getConfig().kyOptions, ...fetchOptions } }
          : {}),
      }),
    );
  };

  /**
   * Escape hatch: send a POST request to any MAPI endpoint not yet wrapped
   * in a dedicated resource method.
   */
  const httpPost = <TData = unknown>(
    path: string,
    options: HttpRequestOptions = {},
  ): Promise<ApiResponse<TData, DefaultThrowOnError>> => {
    const { fetchOptions, ...rest } = options;
    return deps.wrapRequest<TData>(() =>
      client.post({
        url: path,
        ...rest,
        ...(fetchOptions
          ? { kyOptions: { ...client.getConfig().kyOptions, ...fetchOptions } }
          : {}),
      }),
    );
  };

  /**
   * Escape hatch: send a PUT request to any MAPI endpoint not yet wrapped
   * in a dedicated resource method.
   */
  const httpPut = <TData = unknown>(
    path: string,
    options: HttpRequestOptions = {},
  ): Promise<ApiResponse<TData, DefaultThrowOnError>> => {
    const { fetchOptions, ...rest } = options;
    return deps.wrapRequest<TData>(() =>
      client.put({
        url: path,
        ...rest,
        ...(fetchOptions
          ? { kyOptions: { ...client.getConfig().kyOptions, ...fetchOptions } }
          : {}),
      }),
    );
  };

  /**
   * Escape hatch: send a PATCH request to any MAPI endpoint not yet wrapped
   * in a dedicated resource method.
   */
  const httpPatch = <TData = unknown>(
    path: string,
    options: HttpRequestOptions = {},
  ): Promise<ApiResponse<TData, DefaultThrowOnError>> => {
    const { fetchOptions, ...rest } = options;
    return deps.wrapRequest<TData>(() =>
      client.patch({
        url: path,
        ...rest,
        ...(fetchOptions
          ? { kyOptions: { ...client.getConfig().kyOptions, ...fetchOptions } }
          : {}),
      }),
    );
  };

  /**
   * Escape hatch: send a DELETE request to any MAPI endpoint not yet wrapped
   * in a dedicated resource method.
   */
  const httpDelete = <TData = unknown>(
    path: string,
    options: HttpRequestOptions = {},
  ): Promise<ApiResponse<TData, DefaultThrowOnError>> => {
    const { fetchOptions, ...rest } = options;
    return deps.wrapRequest<TData>(() =>
      client.delete({
        url: path,
        ...rest,
        ...(fetchOptions
          ? { kyOptions: { ...client.getConfig().kyOptions, ...fetchOptions } }
          : {}),
      }),
    );
  };

  return {
    assetFolders: createAssetFoldersResource(deps),
    assets: createAssetsResource(deps),
    componentFolders: createComponentFoldersResource(deps),
    datasourceEntries: createDatasourceEntriesResource(deps),
    datasources: createDatasourcesResource(deps),
    experiments: createExperimentsResource(deps),
    delete: httpDelete,
    get: httpGet,
    patch: httpPatch,
    interceptors: client.interceptors as Middleware<
      Request,
      Response,
      unknown,
      ResolvedRequestOptions
    >,
    internalTags: createInternalTagsResource(deps),
    orgs: createOrgsResource<DefaultThrowOnError>({ client, wrapRequest: deps.wrapRequest }),
    post: httpPost,
    presets: createPresetsResource(deps),
    releases: createReleasesResource(deps),
    put: httpPut,
    sharedAssetFolders: createSharedAssetFoldersResource(deps),
    sharedAssets: createSharedAssetsResource(deps),
    sharedInternalTags: createSharedInternalTagsResource(deps),
    spaceRoles: createSpaceRolesResource(deps),
    spaces: createSpacesResource(deps),
    strata: createStrataResource(deps),
    users: createUsersResource<DefaultThrowOnError>({ client, wrapRequest: deps.wrapRequest }),
    webhooks: createWebhooksResource(deps),
    workflowStages: createWorkflowStagesResource(deps),
    workflows: createWorkflowsResource(deps),
  };
}

type StoryblokTypesConfig = { components: Block } | { blocks: Block };

type ResolveComponents<T extends StoryblokTypesConfig> = T extends {
  components: infer C extends Block;
}
  ? C
  : T extends { blocks: infer B extends Block }
    ? B
    : never;

/** Extracts the `fieldType → value` plugin map from a Schema, defaulting to an empty map. */
type ResolveFieldPlugins<T> = T extends { fieldPlugins: infer P } ? P : Record<never, never>;

/**
 * The return type of `createManagementApiClient`, parameterised by `TBlocks` so that
 * `.stories` methods can narrow story content types without touching the runtime object.
 * Component *definitions* (`.components`) are wire-shaped and not narrowed by `TBlocks`.
 */
export type ManagementApiClient<
  TBlocks extends Block = Block,
  TFieldPlugins = Record<never, never>,
  DefaultThrowOnError extends boolean = false,
> = ReturnType<typeof buildResources<DefaultThrowOnError>> & {
  components: ReturnType<typeof createComponentsResource<DefaultThrowOnError>>;
  stories: ReturnType<typeof createStoriesResource<TBlocks, TFieldPlugins, DefaultThrowOnError>>;
  /**
   * Returns the same client instance cast to a version that narrows story content
   * to the provided component types. No runtime cost — type parameter is erased.
   *
   * Accepts either `{ components: ... }` or `{ blocks: ... }` — the latter matches the
   * `Schema` type produced by `@storyblok/schema`'s `InferSchema`.
   *
   * @example
   * ```ts
   * import type { Schema } from './schema';
   *
   * const client = createManagementApiClient({ personalAccessToken: '...' })
   *   .withTypes<Schema>();
   * ```
   */
  withTypes: <T extends StoryblokTypesConfig>() => ManagementApiClient<
    ResolveComponents<T>,
    ResolveFieldPlugins<T>,
    DefaultThrowOnError
  >;
};

export const createManagementApiClient = <DefaultThrowOnError extends boolean = false>(
  config: ManagementApiClientConfig<DefaultThrowOnError>,
): ManagementApiClient<Block, Record<never, never>, DefaultThrowOnError> => {
  const { deps, resources } = createManagementApiClientBase(config);
  const self: ManagementApiClient<Block, Record<never, never>, DefaultThrowOnError> = {
    ...resources,
    components: createComponentsResource<DefaultThrowOnError>(deps),
    stories: createStoriesResource<Block, Record<never, never>, DefaultThrowOnError>(deps),
    withTypes<T extends StoryblokTypesConfig>() {
      return self as unknown as ManagementApiClient<
        ResolveComponents<T>,
        ResolveFieldPlugins<T>,
        DefaultThrowOnError
      >;
    },
  };
  return self;
};
