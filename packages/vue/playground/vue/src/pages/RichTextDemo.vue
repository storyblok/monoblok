<script setup lang="ts">
import { computed } from "vue";
import { StoryblokRichText, useStoryblok } from "@storyblok/vue";
import type { StoryblokRichTextDoc } from "@storyblok/vue";

const story = await useStoryblok("vue/test-richtext", { version: "draft" });

// Story content is untyped here, so each field is a union of every field type.
const isRichTextDoc = (value: unknown): value is StoryblokRichTextDoc =>
  typeof value === "object" &&
  value !== null &&
  "type" in value &&
  value.type === "doc" &&
  "content" in value &&
  Array.isArray(value.content);

const richText = computed(() => {
  const value = story.value?.content.richText;
  return isRichTextDoc(value) ? value : undefined;
});

setTimeout(() => {
  richText.value?.content.push({
    type: "paragraph",
    content: [
      {
        type: "text",
        text: "This is a new paragraph added after 5 seconds.",
      },
    ],
  });
}, 5000);
</script>

<template>
  <StoryblokRichText v-if="richText" :document="richText" />
</template>
