<script setup lang="ts">
const route = useRoute();
const { story, error } = await useStory(`vue/articles/${route.params.slug}`);

if (error.value) {
  throw createError({
    status: error.value.status,
    statusText: error.value.statusText,
  });
}
</script>

<template>
  <main v-editable="story?.content" class="container mx-auto pt-24">
    <h2>{{ story?.content?.title }}</h2>
  </main>
</template>
