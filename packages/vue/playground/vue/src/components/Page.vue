<script setup lang="ts">
import type { StoryblokBlockData } from "@storyblok/vue";

defineProps<{ block: StoryblokBlockData & { body?: StoryblokBlockData[] } }>();
</script>

<template>
  <div v-editable="block" class="px-6" data-test="page">
    <StoryblokBlock v-for="inBlock in block.body" :key="inBlock._uid" :block="inBlock" />
    <slot name="footer"></slot>
  </div>
</template>
