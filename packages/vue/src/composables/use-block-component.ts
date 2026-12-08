import { camelize, capitalize, computed, getCurrentInstance, inject, watch } from "vue";
import type { Component, ComputedRef } from "vue";

import type { StoryblokVueOptions } from "../types";

/** Names the SDK registers its block renderers under. */
const RENDERER_NAMES = ["StoryblokBlock", "StoryblokComponent"];

/**
 * Resolves the registered component for the block named by `getBlockName`,
 * falling back to the fallback component when the plugin enables it, and logs
 * an error when neither is found. Shared by `StoryblokBlock` and the
 * deprecated `StoryblokComponent`.
 */
export const useBlockComponent = (
  getBlockName: () => string | undefined,
): ComputedRef<Component | undefined> => {
  const options: StoryblokVueOptions | undefined = inject("VueSDKOptions");

  const instance = getCurrentInstance();
  const components: Record<string, Component> = instance?.appContext.components ?? {};
  const resolve = (name: string): Component | undefined =>
    components[name] ?? components[camelize(name)] ?? components[capitalize(camelize(name))];
  // A block named like a renderer, e.g. `storyblok_block`, must not render a
  // renderer: it would render itself, or a renderer without the prop it needs.
  const renderers = new Set([instance?.type, ...RENDERER_NAMES.map((name) => components[name])]);

  const fallbackName = options?.customFallbackComponent ?? "FallbackComponent";

  const component = computed(() => {
    const blockName = getBlockName();
    if (!blockName) {
      return undefined;
    }
    const found = [blockName, blockName.replace(/_/g, "-")]
      .map(resolve)
      .find((candidate) => candidate && !renderers.has(candidate));
    if (found || !options?.enableFallbackComponent) {
      return found;
    }
    return resolve(fallbackName);
  });

  watch(
    getBlockName,
    (blockName) => {
      if (component.value || !blockName || !options) {
        return;
      }
      if (options.enableFallbackComponent) {
        console.error(`Is the Fallback component "${fallbackName}" registered properly?`);
        return;
      }
      const pascalName = capitalize(camelize(blockName.replace(/_/g, "-")));
      const hint = /^[A-Z][A-Za-z0-9]*$/.test(pascalName)
        ? `Register it as "${pascalName}": app.component("${pascalName}", ${pascalName}) in Vue, or a storyblok/${pascalName}.vue file in Nuxt.`
        : `Register it as "${blockName}": app.component("${blockName}", YourComponent) in Vue.`;
      console.error(`Component could not be found for block "${blockName}"! ${hint}`);
    },
    { immediate: true },
  );

  return component;
};
