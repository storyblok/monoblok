<script setup lang="ts">
const { slug } = useRoute().params;
const path = Array.isArray(slug) && slug.length > 0 ? slug.join("/") : "home";
const { story } = await useStory(path, ["popular-articles.articles"]);
</script>

<template>
  <div>
    <StoryblokBlock :block="story?.content" />
  </div>
</template>
