import { defineComponent, h } from "vue";
import type { PropType } from "vue";

import { injectStoryblokRegistry, resolveRegistryComponent } from "../registry";
import type { StoryblokRegistry } from "../registry";
import type { StoryblokBlockData } from "../types";
import { warnOnce } from "../warn";

const warn = (registry: StoryblokRegistry | undefined, key: string, message: string): void => {
  if (registry?.warnings !== false) warnOnce(key, message);
};

/**
 * Renders a Storyblok block with the component registered for its type via
 * `createStoryblok` or `provideStoryblokBlocks`. The component receives
 * `block`; any other attributes and slots are passed through. Make its root
 * element editable with `v-editable="block"`.
 *
 * @example
 * ```vue
 * <StoryblokBlock v-for="child in block.body" :key="child._uid" :block="child" />
 * ```
 */
export default defineComponent({
  name: "StoryblokBlock",
  inheritAttrs: false,
  props: {
    /**
     * The block to render. Optional so `story?.content` can be passed while
     * the story may be missing; an undefined block renders nothing and warns
     * (see the `warnings` option).
     */
    block: {
      type: Object as PropType<StoryblokBlockData>,
      required: false,
    },
  },
  setup(props, { attrs, slots }) {
    const registry = injectStoryblokRegistry();

    return () => {
      const { block } = props;
      if (!block) {
        warn(
          registry,
          "undefined-block",
          "[storyblok] <StoryblokBlock /> received an undefined `block` prop and rendered nothing. " +
            "Check that the value you're passing in exists, e.g. `story?.content` when the fetch " +
            "may have failed, or a typo in the prop name (`block`, not `blok`).",
        );
        return null;
      }

      if (!registry) {
        warn(
          registry,
          "no-registry",
          "[storyblok] <StoryblokBlock /> found no registered components. Install them with " +
            "`app.use(createStoryblok({ components }))` or `provideStoryblokBlocks({ components })`.",
        );
        return null;
      }

      // Not a string when e.g. the story is passed instead of `story.content`.
      const hasType = typeof block.component === "string";
      const Resolved =
        (hasType ? resolveRegistryComponent(registry, block.component) : undefined) ??
        registry.fallback;
      if (!Resolved) {
        if (hasType) {
          warn(
            registry,
            `missing:${block.component}`,
            `[storyblok] No component registered for block type "${block.component}". ` +
              "Register it in `createStoryblok({ components })`, provide a `fallback`, or set " +
              "`warnings: false` to silence this.",
          );
        } else {
          warn(
            registry,
            "no-component-field",
            "[storyblok] <StoryblokBlock /> received a `block` without a `component` field and " +
              "rendered nothing. Did you pass the story instead of `story.content`?",
          );
        }
        return null;
      }

      return h(Resolved, { ...attrs, block }, slots);
    };
  },
});
