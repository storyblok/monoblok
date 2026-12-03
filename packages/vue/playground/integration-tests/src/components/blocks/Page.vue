<script setup lang="ts">
import { StoryblokBlock } from "@storyblok/vue";
import type { StoryblokBlockComponentProps, StoryblokBlockData } from "@storyblok/vue";

defineProps<StoryblokBlockComponentProps<{ body?: StoryblokBlockData[] }>>();
</script>

<template>
  <div v-editable="block" class="page">
    <StoryblokBlock v-for="child in block.body" :key="child._uid" :block="child" />
  </div>
</template>
