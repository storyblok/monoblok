import type { Directive } from "vue";

import { storyblokEditable as baseStoryblokEditable } from "@storyblok/live-preview";

import type { StoryblokEditableProps } from "./types";

type EditableBlock = { _editable?: string } | null | undefined;

const EDITABLE_ATTRIBUTES = ["data-blok-c", "data-blok-uid"] as const;

/**
 * Returns the attributes that make a block editable in the Visual Editor.
 * Bind them to the block's root element.
 *
 * @example
 * ```vue
 * <section v-bind="storyblokEditable(block)">{{ block.headline }}</section>
 * ```
 */
export function storyblokEditable(block?: EditableBlock): StoryblokEditableProps {
  return baseStoryblokEditable(block ?? undefined);
}

function applyEditable(el: HTMLElement, block: EditableBlock): void {
  const attrs: Record<string, string | undefined> = storyblokEditable(block);
  for (const name of EDITABLE_ATTRIBUTES) {
    const value = attrs[name];
    if (value === undefined) {
      el.removeAttribute(name);
    } else {
      el.setAttribute(name, value);
    }
  }
}

/**
 * Directive that makes an element editable in the Visual Editor. Registered
 * globally as `v-editable` by `createStoryblok`; import it to use it without
 * the plugin.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * import { vEditable } from "@storyblok/vue";
 * </script>
 *
 * <template>
 *   <section v-editable="block">{{ block.headline }}</section>
 * </template>
 * ```
 */
export const vEditable: Directive<HTMLElement, EditableBlock> = {
  mounted(el, binding) {
    applyEditable(el, binding.value);
  },
  updated(el, binding) {
    applyEditable(el, binding.value);
  },
  getSSRProps(binding) {
    return storyblokEditable(binding.value);
  },
};

// `createStoryblok` and the Nuxt module register `v-editable` globally.
// Declaring it lets vue-tsc and IDEs type-check it in templates under
// `strictTemplates` (https://github.com/storyblok/monoblok/issues/620).
declare module "vue" {
  export interface GlobalDirectives {
    vEditable: typeof vEditable;
  }
}
