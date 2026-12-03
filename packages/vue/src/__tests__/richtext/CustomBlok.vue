<script setup lang="ts">
import type { StoryblokVueRichTextProps } from "../../rich-text-renderer";

defineProps<StoryblokVueRichTextProps["blok"]>();
</script>

<template>
  <aside class="custom-blok">{{ attrs.body?.length }}</aside>
</template>
