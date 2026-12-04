<script setup lang="ts">
const { slug } = useRoute().params;
const path = Array.isArray(slug) && slug.length > 0 ? slug.join("/") : "home";
const { story, error } = await useStory(path, ["popular-articles.articles"]);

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
