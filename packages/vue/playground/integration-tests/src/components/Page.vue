<script setup lang="ts">
import type { StoryblokBlockData, StoryblokRichTextInput } from "@storyblok/vue";

defineProps<{
  block: StoryblokBlockData & { body?: StoryblokBlockData[]; richText?: StoryblokRichTextInput };
}>();
</script>

<template>
  <div v-editable="block" data-test="page">
    <StoryblokBlock v-for="child in block.body" :key="child._uid" :block="child" />
    <StoryblokRichText v-if="block.richText" :document="block.richText" />
  </div>
</template>
