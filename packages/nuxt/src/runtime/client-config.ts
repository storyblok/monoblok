import type { ContentApiClientConfig } from "@storyblok/vue";
import type { StoryblokApiOptions, StoryblokClientOptions } from "../types";

/** Where the module's options put the client config. */
export interface ClientConfigSources {
  clientOptions?: StoryblokClientOptions;
  /** @deprecated Read only for the deprecated top-level option. */
  accessToken?: string;
  /** @deprecated Read only for the deprecated option. */
  apiOptions?: StoryblokApiOptions;
}

/**
 * The `createApiClient` config for the module's clients, or `undefined`
 * without an access token.
 *
 * `clientOptions` comes first, then the deprecated top-level `accessToken`,
 * then the deprecated `apiOptions`, of which only `accessToken` and `region`
 * take effect. It runs at runtime, so runtime config overrides from environment
 * variables apply.
 *
 * Relations and links are inlined unless `clientOptions` turns them off, as
 * `storyblok-js-client` did in version 11. Live updates inline them too, so
 * the fetched story has the same shape as its live updates.
 */
export const resolveClientConfig = ({
  clientOptions = {},
  accessToken: legacyAccessToken,
  apiOptions = {},
}: ClientConfigSources): ContentApiClientConfig<false, boolean, boolean> | undefined => {
  const accessToken = clientOptions.accessToken || legacyAccessToken || apiOptions.accessToken;
  if (!accessToken) {
    return undefined;
  }
  return {
    ...clientOptions,
    accessToken,
    region: clientOptions.region ?? apiOptions.region,
    inlineRelations: clientOptions.inlineRelations ?? true,
    inlineLinks: clientOptions.inlineLinks ?? true,
  };
};
