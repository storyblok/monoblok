<script setup>
const slug = useRoute().params.slug;

const { story } = await useAsyncStoryblok(
	slug && slug.length > 0 ? slug.join('/') : 'home',
	{
		api: {
			version: 'draft',
		},
		bridge: {},
	},
);

useHead({ title: () => story.value?.name });
</script>

<template>
	<StoryblokComponent v-if="story" :blok="story.content" />
</template>
