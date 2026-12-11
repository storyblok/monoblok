import {
  camelize,
  capitalize,
  computed,
  getCurrentInstance,
  inject,
  onServerPrefetch,
  shallowRef,
  watch,
} from "vue";
import type { Component, ComputedRef } from "vue";

import type { StoryblokVueOptions } from "../types";

/** Names the SDK registers its block renderers under. */
const RENDERER_NAMES = ["StoryblokBlock", "StoryblokComponent"];

/** The prop a block component receives its block as. */
export type BlockPropName = "block" | "blok";

type BlockComponent = {
  component: ComputedRef<Component | undefined>;
  propName: ComputedRef<BlockPropName>;
};

const declaresProp = (component: object, name: string): boolean => {
  const props = "props" in component ? component.props : undefined;
  if (Array.isArray(props)) {
    return props.includes(name);
  }
  return typeof props === "object" && props !== null && name in props;
};

/**
 * Returns the loader of an async component that hasn't loaded yet, such as a
 * Nuxt global component, whose props are unknown until it loads.
 */
const pendingAsyncLoader = (
  component: Component | undefined,
): (() => Promise<unknown>) | undefined => {
  if (
    !component ||
    !("__asyncLoader" in component) ||
    typeof component.__asyncLoader !== "function"
  ) {
    return undefined;
  }
  if ("__asyncResolved" in component && component.__asyncResolved) {
    return undefined;
  }
  const load = component.__asyncLoader;
  return () => Promise.resolve(load());
};

/** The loaded component behind an async component, or the component itself. */
const unwrapAsync = (component: object): object =>
  "__asyncResolved" in component &&
  typeof component.__asyncResolved === "object" &&
  component.__asyncResolved !== null
    ? component.__asyncResolved
    : component;

/**
 * Resolves the registered component for the block named by `getBlockName`,
 * falling back to the fallback component when the plugin enables it, and logs
 * an error when neither is found. Shared by `StoryblokBlock` and the
 * deprecated `StoryblokComponent`.
 *
 * `propName` is the prop to pass the block as: `blok` to a component that
 * declares `blok` but not `block`, as block components did before v12, and
 * `block` otherwise. Both renderers use it, so block components can rename
 * `blok` to `block` one at a time, in any order.
 */
export const useBlockComponent = (getBlockName: () => string | undefined): BlockComponent => {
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

  // Bumped when an async component loads, so `propName` reads its props. The
  // async wrapper renders nothing until then, so the prop it gets before
  // doesn't reach the block component.
  const asyncLoads = shallowRef(0);
  watch(
    component,
    (resolved) => {
      // Errors are the async wrapper's to report.
      void pendingAsyncLoader(resolved)?.().then(
        () => asyncLoads.value++,
        () => {},
      );
    },
    { immediate: true },
  );
  // The server renders once, so the re-render after loading never comes. Vue
  // awaits `serverPrefetch` before it renders the component, so load there.
  onServerPrefetch(async () => {
    await pendingAsyncLoader(component.value)?.();
  });
  const propName = computed<BlockPropName>(() => {
    void asyncLoads.value;
    const target = component.value && unwrapAsync(component.value);
    return target && declaresProp(target, "blok") && !declaresProp(target, "block")
      ? "blok"
      : "block";
  });

  return { component, propName };
};
