<script setup lang="ts">
import type { StoryblokBlockData } from "@storyblok/vue";

defineProps<{ block: StoryblokBlockData & { columns?: StoryblokBlockData[] } }>();
</script>

<template>
  <div v-editable="block" data-test="grid">
    <StoryblokBlock v-for="column in block.columns" :key="column._uid" :block="column" />
  </div>
</template>
