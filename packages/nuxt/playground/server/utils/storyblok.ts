import { createApiClient } from "@storyblok/api-client";
import type { H3Event } from "h3";

/** API client for server routes, using the token from the private runtime config. */
export const useServerStoryblokClient = (event: H3Event) =>
  createApiClient({ accessToken: useRuntimeConfig(event).storyblokAccessToken });
