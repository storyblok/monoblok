<script setup lang="ts">
import { StoryblokBlock } from "@storyblok/vue";
import type { StoryblokBlockComponentProps, StoryblokBlockData } from "@storyblok/vue";

defineProps<StoryblokBlockComponentProps<{ columns?: StoryblokBlockData[] }>>();
</script>

<template>
  <div v-editable="block" class="grid">
    <StoryblokBlock v-for="column in block.columns" :key="column._uid" :block="column" />
  </div>
</template>
