<script setup lang="ts">
import type { StoryblokBlockData, StoryblokRichTextInput } from "@storyblok/vue";

defineProps<{ block: StoryblokBlockData & { headline?: string; text?: StoryblokRichTextInput } }>();
</script>

<template>
  <article v-editable="block" data-test="teaser">
    <h2>{{ block.headline }}</h2>
    <StoryblokRichText v-if="block.text" :document="block.text" />
  </article>
</template>
