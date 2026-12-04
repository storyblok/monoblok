<script setup lang="ts">
const { story, error } = await useStory("vue", ["popular-articles.articles"]);

if (error.value) {
  throw createError({
    status: error.value.status,
    statusText: error.value.statusText,
  });
}
</script>

<template>
  <div>
    <StoryblokBlock :block="story?.content" />
  </div>
</template>
