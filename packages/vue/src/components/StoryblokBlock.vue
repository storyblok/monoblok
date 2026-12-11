<script setup lang="ts">
import { ref, useSlots } from "vue";
import type { Slots } from "vue";
import { useBlockComponent } from "../composables/use-block-component.ts";
import type { StoryblokBlockData } from "../types.ts";

const props = defineProps<{ block: StoryblokBlockData }>();

const slots: Slots = useSlots();

const blockRef = ref();
defineExpose({
  value: blockRef,
});

const { component, propName } = useBlockComponent(() => props.block.component);
</script>

<template>
  <component
    :is="component"
    v-if="component"
    ref="blockRef"
    v-bind="{ ...$attrs, [propName]: props.block }"
  >
    <template v-for="name in Object.keys(slots)" #[name]="slotProps">
      <slot :name="name" v-bind="slotProps"></slot>
    </template>
  </component>
</template>
