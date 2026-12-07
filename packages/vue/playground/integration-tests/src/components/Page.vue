<script setup lang="ts">
import type { SbBlokData, StoryblokRichTextInput } from "@storyblok/vue";

defineProps<{ blok: SbBlokData & { body?: SbBlokData[]; richText?: StoryblokRichTextInput } }>();
</script>

<template>
  <div v-editable="blok" data-test="page">
    <StoryblokComponent v-for="child in blok.body" :key="child._uid" :blok="child" />
    <StoryblokRichText v-if="blok.richText" :document="blok.richText" />
  </div>
</template>
