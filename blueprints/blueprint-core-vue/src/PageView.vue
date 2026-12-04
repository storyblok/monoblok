<script setup>
import { StoryblokBlock, useStoryblokState } from '@storyblok/vue';
import { watchEffect } from 'vue';
import { useRoute } from 'vue-router';
import { apiClient } from './storyblok.js';

const slug = useRoute().params.slug;
const { data, error } = await apiClient.stories.get(
	slug && slug.length > 0 ? slug.join('/') : 'home',
	{ query: { version: 'draft' } },
);
// Log every failure but a missing story, such as a wrong token or region.
if (!data && error?.response.status !== 404) console.error(error);

// Takes Visual Editor updates for this story.
const story = useStoryblokState(data?.story);

watchEffect(() => {
	document.title = story.value?.name ?? 'Failed to load story';
});
</script>

<template>
	<StoryblokBlock v-if="story" :block="story.content" />
	<p v-else>Failed to load story.</p>
</template>
