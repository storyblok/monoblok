<script setup>
import { useStoryblok } from '@storyblok/vue';
import { ref, watchEffect } from 'vue';
import { useRoute } from 'vue-router'

const slug = useRoute().params.slug
// useStoryblok throws when the story can't be loaded, for example when it doesn't exist.
const story = await useStoryblok(`${slug ? slug.join('/') : 'home'}`, {
  version: 'draft',
}).catch(() => ref(null));

watchEffect(() => {
  document.title = story.value?.name ?? 'Failed to load story';
});
</script>

<template>
  <StoryblokComponent v-if="story" :blok="story.content" />
  <p v-else>Failed to load story.</p>
</template>