<script setup lang="ts">
import { StoryblokBlock } from "@storyblok/vue";
import type { StoryblokBlockComponentProps, StoryblokBlockData } from "@storyblok/vue";

defineProps<StoryblokBlockComponentProps<{ columns?: StoryblokBlockData[] }>>();
</script>

<template>
  <div v-editable="block" class="flex py-8 mb-6" data-test="grid">
    <div v-for="column in block.columns" :key="column._uid" class="flex-auto px-6">
      <StoryblokBlock :block="column" />
    </div>
  </div>
</template>
