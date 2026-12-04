import { createApiClient } from "@storyblok/api-client";

let client: ReturnType<typeof createApiClient> | undefined;

/** One API client for the app, using the public preview token. */
export const useStoryblokClient = () => {
  client ??= createApiClient({
    accessToken: useRuntimeConfig().public.storyblokAccessToken,
    inlineRelations: true,
  });
  return client;
};
