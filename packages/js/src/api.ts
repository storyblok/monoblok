import { createApiClient } from "@storyblok/api-client";

import type { SbInitResult, SbSDKOptions } from "./types";

/** The `apiOptions` that still take effect. */
const CARRIED_OVER_API_OPTIONS = new Set(["accessToken", "region"]);

const warnAboutDeprecation = (apiOptions: NonNullable<SbSDKOptions["apiOptions"]>): void => {
  const ignored = Object.keys(apiOptions).filter(
    (key) => apiOptions[key] !== undefined && !CARRIED_OVER_API_OPTIONS.has(key),
  );
  const ignoredHint =
    ignored.length > 0
      ? ` These \`apiOptions\` are ignored: ${ignored.map((key) => `\`${key}\``).join(", ")}.`
      : "";
  console.warn(
    "[Storyblok] `storyblokInit` with `apiPlugin` is deprecated and will be removed in the next major version. " +
      "Create the client with `createApiClient({ accessToken, region })` instead." +
      ignoredHint,
  );
};

/**
 * Creates the `@storyblok/api-client` instance that `storyblokInit` returns as
 * `storyblokApi`. Requests throw on an error, and relations and links are
 * inlined, as they were with `storyblok-js-client`, which earlier versions
 * used. Like `storyblok-js-client` by default, the client doesn't cache
 * responses. Of `apiOptions`, only `accessToken` and `region` take effect.
 *
 * @deprecated Use `createApiClient` instead. Removed in the next major version.
 * @todo(next-major): Remove `apiPlugin` with `storyblokInit`.
 */
export default function apiPlugin(options: SbSDKOptions = {}): SbInitResult | undefined {
  const { apiOptions = {} } = options;
  const accessToken = apiOptions.accessToken || options.accessToken;
  if (!accessToken) {
    console.error(
      "You need to provide an access token to interact with Storyblok API. Read https://www.storyblok.com/docs/api/content-delivery#topics/authentication",
    );
    return undefined;
  }
  warnAboutDeprecation(apiOptions);

  return {
    storyblokApi: createApiClient({
      accessToken,
      region: apiOptions.region,
      throwOnError: true,
      inlineRelations: true,
      inlineLinks: true,
      // `storyblok-js-client` cached nothing unless configured to, and the
      // `cache` option it took is ignored here.
      cache: false,
    }),
  };
}
