<script setup lang="ts">
const { slug } = useRoute().params;
const { story } = await useAsyncStoryblok(
  Array.isArray(slug) && slug.length > 0 ? slug.join("/") : "home",
  {
    api: {
      version: "draft",
      language: "en",
      resolve_relations: "popular-articles.articles",
    },
  },
);
</script>

<template>
  <div>
    <StoryblokBlock v-if="story" :block="story.content" />
  </div>
</template>
