<script setup lang="ts">
/**
 * @deprecated Use `StoryblokBlock` instead: `<StoryblokBlock :block="…" />`.
 * Your block components then receive the block as `block` instead of `blok`.
 */
import { ref, useSlots } from "vue";
import type { Slots } from "vue";
import { useBlockComponent } from "../composables/use-block-component.ts";
import { warnDeprecated } from "../deprecation.ts";
import type { StoryblokBlockData } from "../types.ts";

const props = defineProps<{ blok: StoryblokBlockData }>();

warnDeprecated(
  "`StoryblokComponent` is deprecated and will be removed in the next major version. Use `<StoryblokBlock :block>` instead, and rename the `blok` prop of your block components to `block`.",
);

const slots: Slots = useSlots();

const blokRef = ref();
defineExpose({
  value: blokRef,
});

const { component, propName } = useBlockComponent(() => props.blok.component);
</script>

<template>
  <component
    :is="component"
    v-if="component"
    ref="blokRef"
    v-bind="{ ...$attrs, [propName]: props.blok }"
  >
    <template v-for="name in Object.keys(slots)" #[name]="slotProps">
      <slot :name="name" v-bind="slotProps"></slot>
    </template>
  </component>
</template>
