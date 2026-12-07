<script setup lang="ts">
import { useStoryblok } from "@storyblok/vue";

const props = defineProps<{ slug: string }>();

// `useStoryblok` passes `resolve_relations` on to the bridge, so the Visual
// Editor keeps the relations resolved on live updates.
const story = await useStoryblok(
  props.slug,
  { version: "draft", resolve_relations: "featured-articles.posts" },
  { preventClicks: true },
);
</script>

<template>
  <StoryblokComponent v-if="story" :blok="story.content" />
</template>
