<script setup lang="ts">
import type { StoryblokVueRichTextProps } from "../../index.ts";

defineOptions({ inheritAttrs: false });
defineProps<StoryblokVueRichTextProps["bold"]>();
</script>

<template>
  <b data-type="custom-bold">
    <slot></slot>
  </b>
</template>
