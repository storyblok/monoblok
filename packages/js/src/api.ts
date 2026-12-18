import { createApiClient } from "@storyblok/api-client";
import type { ContentApiClientConfig } from "@storyblok/api-client";

import type { SbInitResult, SbSDKOptions } from "./types";

/** The deprecated `apiOptions` that still take effect. */
const CARRIED_OVER_API_OPTIONS = new Set(["accessToken", "region"]);

const warnAboutApiOptions = (apiOptions: NonNullable<SbSDKOptions["apiOptions"]>): void => {
  const keys = Object.keys(apiOptions).filter((key) => apiOptions[key] !== undefined);
  if (keys.length === 0) {
    return;
  }
  const ignored = keys.filter((key) => !CARRIED_OVER_API_OPTIONS.has(key));
  const ignoredHint =
    ignored.length > 0 ? ` Ignored: ${ignored.map((key) => `\`${key}\``).join(", ")}.` : "";
  console.warn(
    "[Storyblok] The `apiOptions` option is deprecated and will be removed in the next major version. " +
      "Use `clientOptions`, which takes the `@storyblok/api-client` options. " +
      `Only \`accessToken\` and \`region\` still take effect.${ignoredHint}`,
  );
};

/**
 * Creates the `@storyblok/api-client` instance that `storyblokInit` returns as
 * `storyblokApi`.
 *
 * Requests throw on an error, and relations and links are inlined, unless
 * `clientOptions` turns that off. Both match `storyblok-js-client`, which
 * earlier versions used.
 */
export default function apiPlugin(
  options: SbSDKOptions<boolean, boolean, boolean> = {},
): SbInitResult<boolean, boolean, boolean> | undefined {
  const { accessToken: topLevelAccessToken, apiOptions = {}, clientOptions = {} } = options;
  warnAboutApiOptions(apiOptions);

  const accessToken = clientOptions.accessToken || apiOptions.accessToken || topLevelAccessToken;
  if (!accessToken) {
    console.error(
      "You need to provide an access token to interact with Storyblok API. Read https://www.storyblok.com/docs/api/content-delivery#topics/authentication",
    );
    return undefined;
  }

  const config: ContentApiClientConfig<boolean, boolean, boolean> = {
    ...clientOptions,
    accessToken,
    region: clientOptions.region ?? apiOptions.region,
    throwOnError: clientOptions.throwOnError ?? true,
    inlineRelations: clientOptions.inlineRelations ?? true,
    inlineLinks: clientOptions.inlineLinks ?? true,
  };
  return { storyblokApi: createApiClient(config) };
}
