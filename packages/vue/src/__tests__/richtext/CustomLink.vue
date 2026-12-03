<script setup lang="ts">
import type { StoryblokVueRichTextProps } from "../../index.ts";

defineOptions({ inheritAttrs: false });
const props = defineProps<StoryblokVueRichTextProps["link"]>();
</script>

<template>
  <a
    data-type="custom-link"
    :href="props?.attrs?.href ?? ''"
    :target="props?.attrs?.target ?? '_blank'"
    v-bind="props.attrs?.custom"
  >
    <slot></slot>
  </a>
</template>
