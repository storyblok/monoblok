import { createApiClient } from "@storyblok/vue";
import type { StoryblokApiClient } from "@storyblok/vue";
import { useRuntimeConfig } from "#imports";
import type { H3Event } from "h3";
import type { AllModuleOptions } from "../../types";

declare module "h3" {
  interface H3EventContext {
    _storyblokClient?: StoryblokApiClient;
  }
}

/**
 * Returns an `@storyblok/api-client` instance for this request, created with
 * the server-only access token. Requires `enableServerClient: true`.
 */
export const serverStoryblokClient = (event: H3Event): StoryblokApiClient => {
  const config = useRuntimeConfig();
  const { accessToken } = config.storyblok as AllModuleOptions;
  const { apiOptions = {} } = config.public.storyblok;

  if (!accessToken) {
    throw new Error(
      `Storyblok access token is not configured. Make sure to set storyblok.accessToken in your nuxt.config.ts and enable storyblok.enableServerClient = true to use the server-side client.`,
    );
  }

  if (!event.context._storyblokClient) {
    event.context._storyblokClient = createApiClient({ ...apiOptions, accessToken });
  }

  return event.context._storyblokClient;
};
