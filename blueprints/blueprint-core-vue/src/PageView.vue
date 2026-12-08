<script setup>
import { useStoryblok } from '@storyblok/vue';
import { ref, watchEffect } from 'vue';
import { useRoute } from 'vue-router'

const slug = useRoute().params.slug
// useStoryblok throws when the story can't be loaded. Log everything but a missing story,
// such as a wrong token or region.
const story = await useStoryblok(`${slug ? slug.join('/') : 'home'}`, {
  version: 'draft',
}).catch((error) => {
  if (error.response?.status !== 404) console.error(error);
  return ref(null);
});

watchEffect(() => {
  document.title = story.value?.name ?? 'Failed to load story';
});
</script>

<template>
  <StoryblokBlock v-if="story" :block="story.content" />
  <p v-else>Failed to load story.</p>
</template>