<script setup lang="ts">
import type { StoryblokVueRichTextProps } from "../../index.ts";

const props = defineProps<StoryblokVueRichTextProps["heading"]>();
</script>

<template>
  <h2 data-type="custom-heading" :data-level="props?.attrs?.level">
    <slot> </slot>
  </h2>
</template>
