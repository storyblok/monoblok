<script setup lang="ts">
import { computed, shallowRef } from "vue";
import { StoryblokRichText, useStoryblokState } from "@storyblok/vue";
import type { StoryblokRichTextNode } from "@storyblok/vue";
import { client, version } from "../storyblok";

type RichTextDoc = { type: "doc"; content: StoryblokRichTextNode[] };

const isRichTextDoc = (value: unknown): value is RichTextDoc =>
  typeof value === "object" &&
  value !== null &&
  "type" in value &&
  value.type === "doc" &&
  "content" in value &&
  Array.isArray(value.content);

const { data } = await client.stories.get("vue/test-richtext", { query: { version } });
// Follows Visual Editor updates to the story.
const story = useStoryblokState(data?.story);

// Added after 5 seconds, to check that the rendered document stays reactive.
const added = shallowRef<StoryblokRichTextNode[]>([]);
setTimeout(() => {
  added.value = [
    {
      type: "paragraph",
      content: [{ type: "text", text: "This is a new paragraph added after 5 seconds." }],
    },
  ];
}, 5000);

const richText = computed<RichTextDoc | undefined>(() => {
  const field = story.value?.content.richText;
  return isRichTextDoc(field)
    ? { ...field, content: [...field.content, ...added.value] }
    : undefined;
});
</script>

<template>
  <StoryblokRichText v-if="richText" :document="richText" />
</template>
