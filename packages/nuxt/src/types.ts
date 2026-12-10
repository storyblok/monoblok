import type { ContentApiClientConfig } from "@storyblok/vue";

/**
 * The `createApiClient` options the module accepts in `nuxt.config.ts`.
 *
 * Nuxt serializes module options into the runtime config, so only options that
 * survive serialization are accepted. For functions such as `fetch` or a
 * custom cache provider, set `usePlugin: false` and install `StoryblokVue`
 * with your own client in a Nuxt plugin.
 */
export type StoryblokApiOptions = Pick<
  ContentApiClientConfig<false, boolean, boolean>,
  | "region"
  | "baseUrl"
  | "headers"
  | "inlineRelations"
  | "inlineLinks"
  | "circularRelations"
  | "timeout"
>;

export interface PublicModuleOptions {
  enableSudoMode: boolean;
  usePlugin: boolean; // legacy opt. for enableSudoMode
  bridge: boolean; // Visual Editor live updates on/off
  devtools: boolean; // enable nuxt/devtools integration
  apiOptions: StoryblokApiOptions; // @storyblok/api-client options
  componentsDir: string; // enable storyblok global directory for components
  enableServerClient: boolean; // keep accessToken server-side only
  enableFallbackComponent?: boolean;
  customFallbackComponent?: string;
}

export interface AllModuleOptions extends PublicModuleOptions {
  accessToken: string;
}

declare module "@nuxt/schema" {
  interface NuxtConfig {
    storyblok?: Partial<AllModuleOptions>;
  }
  interface NuxtOptions {
    storyblok: AllModuleOptions;
  }
}
