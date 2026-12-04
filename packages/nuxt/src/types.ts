export interface ModuleOptions {
  /**
   * Directory whose components render Storyblok blocks. Each component is
   * registered under its Nuxt component name, which `StoryblokBlock` matches
   * against a block's technical name (`emoji_randomizer` and
   * `emoji-randomizer` both render `EmojiRandomizer`). Components load only
   * when a block of their type renders.
   *
   * Set to `false` to register block components yourself with
   * `createStoryblok` from `@storyblok/vue`.
   *
   * @default "~/storyblok"
   */
  componentsDir: string | false;
  /**
   * Name of a component in `componentsDir` rendered for block types that have
   * no component, e.g. `"FallbackBlock"`.
   */
  fallbackComponent?: string;
  /**
   * Logs a warning when `StoryblokBlock` renders nothing, e.g. for a block
   * type with no component in `componentsDir`. Set to `false` to silence
   * them. Applies only with `componentsDir`.
   *
   * @default true
   */
  warnings?: boolean;
  /** Adds a Storyblok tab to Nuxt DevTools. */
  devtools: boolean;
}

declare module "@nuxt/schema" {
  interface NuxtConfig {
    storyblok?: Partial<ModuleOptions>;
  }
  interface NuxtOptions {
    storyblok: ModuleOptions;
  }
}
