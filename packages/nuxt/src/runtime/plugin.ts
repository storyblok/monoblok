import { createApiClient, StoryblokVue } from "@storyblok/vue";
import { defineNuxtPlugin, useRuntimeConfig } from "#app";
import type { AllModuleOptions } from "../types";
import { resolveClientConfig } from "./client-config";

export default defineNuxtPlugin(({ vueApp }) => {
  // Nuxt types the runtime config from the module's defaults, which leave out
  // the optional options.
  const storyblok: Partial<AllModuleOptions> = useRuntimeConfig().public.storyblok;
  const { bridge, enableFallbackComponent, customFallbackComponent } = storyblok;

  // With `enableServerClient`, the access token stays out of the public runtime
  // config, so the app has no client: fetch through `#storyblok/server`.
  // The plugin runs once per app, so each server-rendered request gets its own
  // client.
  const config = storyblok.enableServerClient ? undefined : resolveClientConfig(storyblok);
  const client = config ? createApiClient(config) : undefined;

  vueApp.use(StoryblokVue, { client, bridge, enableFallbackComponent, customFallbackComponent });
});
