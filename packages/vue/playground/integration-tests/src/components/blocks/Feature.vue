<script setup lang="ts">
import type { StoryblokBlockComponentProps } from "@storyblok/vue";

defineProps<StoryblokBlockComponentProps<{ name?: string }>>();
</script>

<template>
  <article v-editable="block">{{ block.name }}</article>
</template>
