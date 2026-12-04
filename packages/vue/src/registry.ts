import { camelize, hasInjectionContext, inject, markRaw, provide } from "vue";
import type { Component, InjectionKey, Plugin } from "vue";

import { vEditable } from "./storyblok-editable";
import type { StoryblokBlocksOptions, StoryblokComponentMap } from "./types";
import { warnOnce } from "./warn";

/** Components registered at one level, indexed once when the registry is created. */
export interface StoryblokComponentIndex {
  /** By key, as registered. */
  exact: Map<string, Component>;
  /** By {@link toCanonicalName} of the key. When keys share one, the first key wins. */
  canonical: Map<string, Component>;
  /** Canonical names that more than one key shares, with those keys in order. */
  collisions: Map<string, string[]>;
}

/** Resolved block registry shared with every `StoryblokBlock` below its provider. */
export interface StoryblokRegistry {
  /** Components registered at this level only. */
  components: StoryblokComponentIndex;
  /** The registry this one was provided on top of, searched after it. */
  parent?: StoryblokRegistry;
  fallback?: Component;
  warnings: boolean;
}

export const STORYBLOK_REGISTRY_KEY: InjectionKey<StoryblokRegistry> = Symbol("StoryblokRegistry");

/**
 * The one spelling a block name and a registered key are compared by:
 * kebab-case, with `_` read as `-`. Going through camelCase first lets
 * `hero_2_col` and `Hero2Col` meet at `hero2-col`, as Vue's own name
 * resolution would.
 */
export function toCanonicalName(name: string): string {
  return camelize(name.replace(/_/g, "-"))
    .replace(/\B([A-Z])/g, "-$1")
    .toLowerCase();
}

/**
 * Indexes `components` by key and by canonical name. Storyblok allows block
 * names that differ only in spelling, e.g. `teaser` and `Teaser`, so both keys
 * stay reachable by their exact name.
 */
function indexComponents(components: StoryblokComponentMap = {}): StoryblokComponentIndex {
  const index: StoryblokComponentIndex = {
    exact: new Map(),
    canonical: new Map(),
    collisions: new Map(),
  };
  const firstKeys = new Map<string, string>();
  for (const [key, entry] of Object.entries(components)) {
    // Components never need to be reactive; keep Vue from proxying them.
    const component = markRaw(entry);
    index.exact.set(key, component);

    const name = toCanonicalName(key);
    const firstKey = firstKeys.get(name);
    if (firstKey === undefined) {
      firstKeys.set(name, key);
      index.canonical.set(name, component);
    } else {
      index.collisions.set(name, [...(index.collisions.get(name) ?? [firstKey]), key]);
    }
  }
  return index;
}

/**
 * Creates the Vue plugin that registers the components rendering Storyblok
 * blocks for the whole app. `StoryblokBlock` and `StoryblokRichText` read
 * them from anywhere in the component tree. It also registers the
 * `v-editable` directive globally.
 *
 * State lives on the app instance, so it is safe to create one app per
 * request during SSR.
 *
 * @example
 * ```ts
 * import { createApp, defineAsyncComponent } from "vue";
 * import { createStoryblok } from "@storyblok/vue";
 * import Page from "./blocks/Page.vue";
 *
 * createApp(App)
 *   .use(
 *     createStoryblok({
 *       components: {
 *         page: Page,
 *         teaser: defineAsyncComponent(() => import("./blocks/Teaser.vue")),
 *       },
 *       fallback: Fallback,
 *     }),
 *   )
 *   .mount("#app");
 * ```
 */
export function createStoryblok(options: StoryblokBlocksOptions = {}): Plugin {
  return {
    install(app) {
      // The Nuxt module registers it too when `componentsDir` is `false`.
      if (!app.directive("editable")) app.directive("editable", vEditable);
      app.provide(STORYBLOK_REGISTRY_KEY, {
        components: indexComponents(options.components),
        fallback: options.fallback && markRaw(options.fallback),
        warnings: options.warnings ?? true,
      });
    },
  };
}

/**
 * Registers block components for the calling component and its descendants,
 * on top of the ones registered higher up (e.g. with `createStoryblok`).
 * Components given here take precedence; `fallback` replaces the inherited one.
 *
 * Call it in `setup`.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * import { provideStoryblokBlocks } from "@storyblok/vue";
 * import CompactTeaser from "./CompactTeaser.vue";
 *
 * provideStoryblokBlocks({ components: { teaser: CompactTeaser } });
 * </script>
 * ```
 */
export function provideStoryblokBlocks(options: StoryblokBlocksOptions): void {
  const parent = inject(STORYBLOK_REGISTRY_KEY, undefined);
  provide(STORYBLOK_REGISTRY_KEY, {
    components: indexComponents(options.components),
    parent,
    fallback: options.fallback ? markRaw(options.fallback) : parent?.fallback,
    warnings: options.warnings ?? parent?.warnings ?? true,
  });
}

/** The nearest block registry, or `undefined` outside a provider or `setup`. */
export function injectStoryblokRegistry(): StoryblokRegistry | undefined {
  return hasInjectionContext() ? inject(STORYBLOK_REGISTRY_KEY, undefined) : undefined;
}

/**
 * Looks up a block's component in `registry`, then in the registries it was
 * provided on top of, so the nearest registration wins whatever its spelling.
 * Within one registry, a key equal to the block's name wins over one that
 * matches only by spelling.
 */
export function resolveRegistryComponent(
  registry: StoryblokRegistry,
  name: string,
): Component | undefined {
  let canonicalName: string | undefined;
  for (let scope: StoryblokRegistry | undefined = registry; scope; scope = scope.parent) {
    const { exact, canonical, collisions } = scope.components;
    const exactMatch = exact.get(name);
    if (exactMatch) return exactMatch;

    canonicalName ??= toCanonicalName(name);
    const match = canonical.get(canonicalName);
    if (!match) continue;

    const keys = collisions.get(canonicalName);
    if (keys && scope.warnings) {
      warnOnce(
        `ambiguous:${name}`,
        `[storyblok] Block type "${name}" matches the component keys ` +
          `${keys.map((key) => `"${key}"`).join(", ")} only by spelling, so "${keys[0]}" ` +
          `renders it. Register "${name}" to choose its component.`,
      );
    }
    return match;
  }
  return undefined;
}
