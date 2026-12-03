<script setup lang="ts">
import { StoryblokBlock } from "@storyblok/vue";
import type { StoryblokBlockComponentProps, StoryblokBlockData } from "@storyblok/vue";

defineProps<StoryblokBlockComponentProps<{ body?: StoryblokBlockData[] }>>();
</script>

<template>
  <div v-editable="block" class="px-6" data-test="page">
    <StoryblokBlock v-for="child in block.body" :key="child._uid" :block="child" />
    <slot name="footer"></slot>
  </div>
</template>
