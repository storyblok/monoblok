<script setup lang="ts">
const { story, error } = await useAsyncStoryblok("vue", {
  api: {
    version: "draft",
    language: "en",
    resolve_relations: "popular-articles.articles",
  },
});

if (error.value) {
  throw createError({
    statusCode: error.value.statusCode,
    statusMessage: error.value.statusMessage,
  });
}
</script>

<template>
  <div>
    <StoryblokBlock v-if="story && !error" :block="story.content" />
    <div v-else-if="error">Error: {{ error.message }}</div>
  </div>
</template>
