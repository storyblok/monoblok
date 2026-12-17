<script setup lang="ts">
import type { StoryblokBlockData } from "@storyblok/vue";

defineProps<{ block: StoryblokBlockData & { columns?: StoryblokBlockData[] } }>();
</script>

<template>
  <div v-editable="block" class="flex py-8 mb-6" data-test="grid">
    <div v-for="inBlock in block.columns" :key="inBlock._uid" class="flex-auto px-6">
      <StoryblokBlock :block="inBlock" />
    </div>
  </div>
</template>
