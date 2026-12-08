import type { ContentApiClientConfig } from "@storyblok/vue";

type ClientConfig = ContentApiClientConfig<false, boolean, boolean>;
type CacheConfig = NonNullable<ClientConfig["cache"]>;
type RetryConfig = NonNullable<ClientConfig["retry"]>;

/**
 * The `createApiClient` options the module accepts in `nuxt.config.ts`.
 *
 * Nuxt serializes module options into the runtime config, so only options that
 * survive serialization are accepted. For functions such as `fetch`, a custom
 * cache provider or strategy, or `retry.shouldRetry`, set `enableSudoMode: true`
 * and install `StoryblokVue` with your own client in a Nuxt plugin.
 *
 * `inlineRelations` and `inlineLinks` default to `true`, as relations and
 * links were inlined in version 11.
 */
export type StoryblokClientOptions = Pick<
  ClientConfig,
  "region" | "baseUrl" | "headers" | "inlineRelations" | "inlineLinks" | "timeout" | "rateLimit"
> & {
  /** The access token of your space. With `enableServerClient`, it stays server-only. */
  accessToken?: string;
  cache?: Omit<CacheConfig, "provider" | "strategy" | "onRevalidationError"> & {
    strategy?: Extract<CacheConfig["strategy"], string>;
  };
  retry?: Omit<RetryConfig, "delay" | "jitter" | "shouldRetry"> & { jitter?: boolean };
};

/**
 * The `storyblok-js-client` options of version 11.
 *
 * @deprecated Use `clientOptions` instead. Only `accessToken`, `region`,
 * `headers` and `endpoint` (as `baseUrl`) still take effect; every other
 * option is ignored. Removed in the next major version.
 */
export interface StoryblokApiOptions {
  accessToken?: string;
  region?: ClientConfig["region"];
  headers?: Record<string, string>;
  /** The API URL including its version path, such as `https://api.storyblok.com/v2`. */
  endpoint?: string;
  [option: string]: unknown;
}

export interface PublicModuleOptions {
  /** The `@storyblok/api-client` options the module creates its client with. */
  clientOptions: StoryblokClientOptions;
  /** Skips the module's plugin, so you install `StoryblokVue` with your own client. */
  enableSudoMode: boolean;
  bridge: boolean; // Visual Editor live updates on/off
  devtools: boolean; // enable nuxt/devtools integration
  componentsDir: string; // enable storyblok global directory for components
  enableServerClient: boolean; // keep the access token server-side only
  enableFallbackComponent?: boolean;
  customFallbackComponent?: string;
  /**
   * @deprecated Use `enableSudoMode` instead: `usePlugin: false` is
   * `enableSudoMode: true`. Removed in the next major version.
   */
  usePlugin?: boolean;
  /**
   * @deprecated Use `clientOptions` instead. Removed in the next major version.
   */
  apiOptions?: StoryblokApiOptions;
}

export interface AllModuleOptions extends PublicModuleOptions {
  /**
   * @deprecated Use `clientOptions.accessToken` instead. Removed in the next
   * major version.
   */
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
