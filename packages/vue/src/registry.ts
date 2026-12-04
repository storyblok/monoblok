import { camelize, hasInjectionContext, inject, markRaw, provide } from "vue";
import type { Component, InjectionKey, Plugin } from "vue";

import { vEditable } from "./storyblok-editable";
import type { StoryblokBlocksOptions, StoryblokComponentMap } from "./types";
import { warnOnce } from "./warn";

/** Resolved block registry shared with every `StoryblokBlock` below its provider. */
export interface StoryblokRegistry {
  /** Components registered at this level only, keyed by {@link toCanonicalName}. */
  components: Map<string, Component>;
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
 * Keys `components` by their canonical name, once per registry, and warns
 * when two keys share one: only the first of them can ever render.
 */
function normalizeComponents(
  components: StoryblokComponentMap = {},
  warnings: boolean,
): Map<string, Component> {
  const normalized = new Map<string, Component>();
  const keys = new Map<string, string>();
  for (const [key, component] of Object.entries(components)) {
    const name = toCanonicalName(key);
    const registeredKey = keys.get(name);
    if (registeredKey !== undefined) {
      if (warnings) {
        warnOnce(
          `collision:${registeredKey}:${key}`,
          `[storyblok] The component keys "${registeredKey}" and "${key}" match the same block ` +
            `type, so "${key}" never renders. Remove one of them.`,
        );
      }
      continue;
    }
    keys.set(name, key);
    // Components never need to be reactive; keep Vue from proxying them.
    normalized.set(name, markRaw(component));
  }
  return normalized;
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
      const warnings = options.warnings ?? true;
      app.provide(STORYBLOK_REGISTRY_KEY, {
        components: normalizeComponents(options.components, warnings),
        fallback: options.fallback && markRaw(options.fallback),
        warnings,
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
  const warnings = options.warnings ?? parent?.warnings ?? true;
  provide(STORYBLOK_REGISTRY_KEY, {
    components: normalizeComponents(options.components, warnings),
    parent,
    fallback: options.fallback ? markRaw(options.fallback) : parent?.fallback,
    warnings,
  });
}

/** The nearest block registry, or `undefined` outside a provider or `setup`. */
export function injectStoryblokRegistry(): StoryblokRegistry | undefined {
  return hasInjectionContext() ? inject(STORYBLOK_REGISTRY_KEY, undefined) : undefined;
}

/**
 * Looks up a block's component in `registry`, then in the registries it was
 * provided on top of, so the nearest registration wins whatever its spelling.
 */
export function resolveRegistryComponent(
  registry: StoryblokRegistry,
  name: string,
): Component | undefined {
  const canonicalName = toCanonicalName(name);
  for (let scope: StoryblokRegistry | undefined = registry; scope; scope = scope.parent) {
    const component = scope.components.get(canonicalName);
    if (component) return component;
  }
  return undefined;
}
