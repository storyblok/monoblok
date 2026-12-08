import type { ClientConfigSources } from "./runtime/client-config";
import { endpointOrigin } from "./runtime/client-config";
import type { AllModuleOptions, StoryblokClientOptions } from "./types";

/** The `apiOptions` that still take effect, read by `resolveClientConfig`. */
const CARRIED_OVER_API_OPTIONS = new Set(["accessToken", "region", "headers", "endpoint"]);

/** What replaces the version 11 `apiOptions` that are ignored. */
const IGNORED_API_OPTION_HINTS: Record<string, string> = {
  timeout: "set `clientOptions.timeout`, now in milliseconds",
  version: "pass `version` in the `api` option of `useAsyncStoryblok`",
  cache: "see `clientOptions.cache`",
  maxRetries: "set `clientOptions.retry.limit`",
  rateLimit: "set `clientOptions.rateLimit`",
  fetch: "set `enableSudoMode: true` and create your own client",
  responseInterceptor: "set `enableSudoMode: true` and create your own client",
};

const REMOVAL = "will be removed in the next major version";

/** The warnings for the deprecated options in `options`. */
export const getDeprecationWarnings = (options: Partial<AllModuleOptions>): string[] => {
  const warnings: string[] = [];

  if (options.accessToken) {
    warnings.push(
      `\`storyblok.accessToken\` is deprecated and ${REMOVAL}. Move it to \`storyblok.clientOptions.accessToken\`.`,
    );
  }

  if (options.usePlugin !== undefined) {
    const equivalent =
      options.usePlugin === false ? " `usePlugin: false` is `enableSudoMode: true`." : "";
    warnings.push(
      `\`storyblok.usePlugin\` is deprecated and ${REMOVAL}. Use \`storyblok.enableSudoMode\` instead.${equivalent}`,
    );
  }

  const apiOptions = options.apiOptions ?? {};
  const keys = Object.keys(apiOptions).filter((key) => apiOptions[key] !== undefined);
  if (keys.length > 0) {
    const carried = keys
      .filter((key) => CARRIED_OVER_API_OPTIONS.has(key))
      .map((key) => (key === "endpoint" ? "`endpoint` (as `baseUrl`)" : `\`${key}\``));
    const move = carried.length > 0 ? ` Move ${carried.join(", ")} there.` : "";
    warnings.push(
      `\`storyblok.apiOptions\` is deprecated and ${REMOVAL}. Use \`storyblok.clientOptions\`, which takes the \`@storyblok/api-client\` options.${move}`,
    );

    const ignored = keys
      .filter(
        (key) =>
          !CARRIED_OVER_API_OPTIONS.has(key) ||
          (key === "endpoint" && endpointOrigin(apiOptions.endpoint) === undefined),
      )
      .map((key) => {
        const hint = IGNORED_API_OPTION_HINTS[key];
        return hint ? `\`${key}\` (${hint})` : `\`${key}\``;
      });
    if (ignored.length > 0) {
      warnings.push(
        `These \`storyblok.apiOptions\` have no effect and are ignored: ${ignored.join(", ")}.`,
      );
    }
  }

  return warnings;
};

/** The module's runtime config: `server` is set only with `enableServerClient`. */
export interface StoryblokRuntimeConfig {
  server?: ClientConfigSources;
  public: PublicRuntimeOptions;
}

/** The module options in the public runtime config, with every token key set. */
type PublicRuntimeOptions = Omit<AllModuleOptions, "clientOptions"> & {
  clientOptions: StoryblokClientOptions & { accessToken: string };
};

/**
 * Splits the module options into runtime config. With `enableServerClient`,
 * every access token moves to the server-only config, and the public config
 * keeps the token keys empty. Empty tokens keep their keys, so environment
 * variables such as `NUXT_STORYBLOK_CLIENT_OPTIONS_ACCESS_TOKEN` can override
 * them.
 */
export const toRuntimeConfig = (options: AllModuleOptions): StoryblokRuntimeConfig => {
  const { accessToken, clientOptions, apiOptions } = options;
  if (!options.enableServerClient) {
    return {
      public: {
        ...options,
        clientOptions: { ...clientOptions, accessToken: clientOptions.accessToken ?? "" },
      },
    };
  }
  const server: ClientConfigSources = {
    accessToken,
    clientOptions: { accessToken: clientOptions.accessToken ?? "" },
  };
  const publicOptions: PublicRuntimeOptions = {
    ...options,
    accessToken: "",
    clientOptions: { ...clientOptions, accessToken: "" },
  };
  if (apiOptions) {
    const { accessToken: apiAccessToken, ...publicApiOptions } = apiOptions;
    if (apiAccessToken) {
      server.apiOptions = { accessToken: apiAccessToken };
    }
    publicOptions.apiOptions = publicApiOptions;
  }
  return { server, public: publicOptions };
};
