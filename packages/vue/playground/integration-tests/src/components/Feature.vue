<script setup lang="ts">
import type { StoryblokBlockData } from "@storyblok/vue";

defineProps<{ block: StoryblokBlockData & { name?: string } }>();
</script>

<template>
  <article v-editable="block" data-test="feature">{{ block.name }}</article>
</template>
