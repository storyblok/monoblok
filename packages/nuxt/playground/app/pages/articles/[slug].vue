<script setup lang="ts">
const route = useRoute();
const { story } = await useStory(`vue/articles/${route.params.slug}`);
</script>

<template>
  <main v-editable="story?.content" class="container mx-auto pt-24">
    <h2>{{ story?.content?.title }}</h2>
  </main>
</template>
