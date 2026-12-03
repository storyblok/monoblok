<script setup>
import { useStoryblok } from '@storyblok/vue';
import { watchEffect } from 'vue';
import { useRoute } from 'vue-router'

const slug = useRoute().params.slug
const story = await useStoryblok(`${slug ? slug.join('/') : 'home'}`, {
  version: 'draft',
});

watchEffect(() => {
  if (story.value) document.title = story.value.name;
});
</script>

<template>
  <StoryblokComponent v-if="story" :blok="story.content" />
</template>