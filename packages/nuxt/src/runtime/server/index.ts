import { createApiClient } from "@storyblok/vue";
import type { StoryblokApiClient } from "@storyblok/vue";
import { useRuntimeConfig } from "#imports";
import type { H3Event } from "h3";
import type { AllModuleOptions } from "../../types";
import type { ClientConfigSources } from "../client-config";
import { resolveClientConfig } from "../client-config";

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
  if (event.context._storyblokClient) {
    return event.context._storyblokClient;
  }

  const runtimeConfig = useRuntimeConfig();
  // The server-only config holds the access tokens; the public one, the rest.
  const server: ClientConfigSources = runtimeConfig.storyblok ?? {};
  const publicOptions: Partial<AllModuleOptions> = runtimeConfig.public.storyblok;
  const config = resolveClientConfig({
    accessToken: server.accessToken,
    clientOptions: {
      ...publicOptions.clientOptions,
      accessToken: server.clientOptions?.accessToken,
    },
    apiOptions: { ...publicOptions.apiOptions, accessToken: server.apiOptions?.accessToken },
  });

  if (!config) {
    throw new Error(
      `Storyblok access token is not configured. Set storyblok.clientOptions.accessToken in your nuxt.config.ts and enable storyblok.enableServerClient = true to use the server-side client.`,
    );
  }

  event.context._storyblokClient = createApiClient(config);

  return event.context._storyblokClient;
};
