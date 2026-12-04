import type { storyblokEditable } from "@storyblok/live-preview";
import type { Component } from "vue";

/**
 * A content block as returned by the Storyblok Content Delivery API.
 *
 * Every block carries a `component` field holding the technical name of the
 * Storyblok block, which is the key used to look up its renderer.
 */
export type StoryblokBlockData<T extends Record<string, any> = Record<string, unknown>> = T & {
  _uid?: string;
  component: string;
  _editable?: string;
};

/**
 * Editable attributes for the Visual Editor, as returned by
 * `storyblokEditable(block)`. Use them when `v-editable` does not fit, e.g.
 * `v-bind="storyblokEditable(block)"`.
 */
export type StoryblokEditableProps = ReturnType<typeof storyblokEditable>;

/**
 * Map of Storyblok technical block names to the components rendering them.
 */
export type StoryblokComponentMap = Record<string, Component>;

/**
 * Props received by a component registered with `createStoryblok` or
 * `provideStoryblokBlocks`.
 *
 * `T` describes the block's own fields. Intersect any additional props the
 * component accepts, e.g.
 * `defineProps<StoryblokBlockComponentProps<Fields> & { locale: string }>()`.
 */
export type StoryblokBlockComponentProps<T extends object = object> = {
  /** The block content being rendered. */
  block: StoryblokBlockData<T>;
};

export interface StoryblokBlocksOptions {
  /**
   * Map of Storyblok technical block names to the components rendering them.
   *
   * Keys and block names match whatever their spelling: kebab-case,
   * snake_case, camelCase or PascalCase. So `{ EmojiRandomizer }` renders an
   * `emoji_randomizer` or `emoji-randomizer` block. Two keys that differ only
   * in spelling, e.g. `teaser` and `Teaser`, log a warning, and the first one
   * is used. Wrap a component in `defineAsyncComponent`
   * to load it only when a block of its type renders.
   *
   * @example { page: Page, teaser: defineAsyncComponent(() => import("./Teaser.vue")) }
   */
  components?: StoryblokComponentMap;

  /**
   * Rendered for block types that are not present in `components`. Receives
   * the same props as a registered component.
   *
   * Without a fallback, an unregistered block type renders nothing and logs a
   * warning (see `warnings`). To report it elsewhere, provide a fallback that
   * does so.
   */
  fallback?: Component;

  /**
   * Logs a warning when `StoryblokBlock` renders nothing: for an undefined
   * `block`, a block without a `component` field, or a block type with no
   * registered component and no `fallback`. Each warning prints once. Set to
   * `false` to silence them. In `provideStoryblokBlocks`, omit it to inherit
   * the value from the registry higher up.
   *
   * @default true
   */
  warnings?: boolean;
}
