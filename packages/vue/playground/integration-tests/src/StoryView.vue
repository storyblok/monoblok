<script setup lang="ts">
import { StoryblokBlock, useStoryblokState } from "@storyblok/vue";
import { client } from "./storyblok";

const props = defineProps<{ slug: string }>();

const { data, error } = await client.stories.get(props.slug, {
  query: { version: "draft", resolve_relations: "featured-articles.posts" },
});

if (!data) {
  throw error ?? new Error(`Story not found for slug "${props.slug}"`);
}

const story = useStoryblokState(data.story, {
  preventClicks: true,
  resolveLinks: "url",
  resolveRelations: ["featured-articles.posts"],
});
</script>

<template>
  <StoryblokBlock :block="story?.content" />
</template>
