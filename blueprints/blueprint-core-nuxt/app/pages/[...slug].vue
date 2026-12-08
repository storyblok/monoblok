<script setup>
const slug = useRoute().params.slug;

const { story } = await useAsyncStoryblok(
	slug && slug.length > 0 ? slug.join('/') : 'home',
	{
		api: {
			version: 'draft',
		},
	},
);

// Shows Nuxt's 404 page. Nuxt replaces the API's error with a 500 on the server, so the page can't
// tell a missing story from other failures, such as a wrong token.
if (!story.value) {
	throw createError({ statusCode: 404, statusMessage: 'Story not found', fatal: true });
}

useHead({ title: () => story.value?.name });
</script>

<template>
	<StoryblokBlock v-if="story" :block="story.content" />
</template>
