<script setup lang="ts">
import { StoryblokRichText } from "@storyblok/vue";
import type { StoryblokBlockComponentProps, StoryblokRichTextInput } from "@storyblok/vue";

defineProps<StoryblokBlockComponentProps<{ headline?: string; text?: StoryblokRichTextInput }>>();
</script>

<template>
  <article v-editable="block">
    <h2>{{ block.headline }}</h2>
    <StoryblokRichText :document="block.text" />
  </article>
</template>
