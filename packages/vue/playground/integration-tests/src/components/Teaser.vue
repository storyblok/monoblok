<script setup lang="ts">
import type { SbBlokData, StoryblokRichTextInput } from "@storyblok/vue";

defineProps<{ blok: SbBlokData & { headline?: string; text?: StoryblokRichTextInput } }>();
</script>

<template>
  <article v-editable="blok" data-test="teaser">
    <h2>{{ blok.headline }}</h2>
    <StoryblokRichText v-if="blok.text" :document="blok.text" />
  </article>
</template>
