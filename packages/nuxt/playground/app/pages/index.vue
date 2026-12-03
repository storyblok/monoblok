<script setup lang="ts">
const { story, error } = await useStory("vue", ["popular-articles.articles"]);

if (error.value) {
  throw createError({
    statusCode: error.value.statusCode,
    statusMessage: error.value.statusMessage,
  });
}
</script>

<template>
  <div>
    <StoryblokBlock :block="story?.content" />
  </div>
</template>
