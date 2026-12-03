import { camelize, capitalize, hasInjectionContext, inject, markRaw, provide } from "vue";
import type { Component, InjectionKey, Plugin } from "vue";

import { vEditable } from "./storyblok-editable";
import type { StoryblokBlocksOptions, StoryblokComponentMap } from "./types";

/** Resolved block registry shared with every `StoryblokBlock` below its provider. */
export interface StoryblokRegistry {
  /** Components registered at this level only. */
  components: StoryblokComponentMap;
  /** The registry this one was provided on top of, searched after it. */
  parent?: StoryblokRegistry;
  fallback?: Component;
  warnings: boolean;
}

export const STORYBLOK_REGISTRY_KEY: InjectionKey<StoryblokRegistry> = Symbol("StoryblokRegistry");

function markComponentsRaw(components: StoryblokComponentMap = {}): StoryblokComponentMap {
  // Components never need to be reactive; keep Vue from proxying them.
  return Object.fromEntries(
    Object.entries(components).map(([name, component]) => [name, markRaw(component)]),
  );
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
        components: markComponentsRaw(options.components),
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
    components: markComponentsRaw(options.components),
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
 */
export function resolveRegistryComponent(
  registry: StoryblokRegistry,
  name: string,
): Component | undefined {
  for (let scope: StoryblokRegistry | undefined = registry; scope; scope = scope.parent) {
    const component = resolveBlockComponent(scope.components, name);
    if (component) return component;
  }
  return undefined;
}

/**
 * Looks up a block's component by its exact technical name, then by the
 * kebab-case, camelCase and PascalCase forms of it (with `_` read as `-`),
 * matching how Vue resolves component names.
 */
export function resolveBlockComponent(
  components: StoryblokComponentMap,
  name: string,
): Component | undefined {
  const kebab = name.replace(/_/g, "-");
  const camel = camelize(kebab);

  for (const candidate of [name, kebab, camel, capitalize(camel)]) {
    if (Object.hasOwn(components, candidate)) {
      return components[candidate];
    }
  }
  return undefined;
}
