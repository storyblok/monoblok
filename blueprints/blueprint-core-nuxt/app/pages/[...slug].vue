<script setup>
const slug = useRoute().params.slug;

const { story, error } = await useAsyncStoryblok(
	slug && slug.length > 0 ? slug.join('/') : 'home',
	{
		api: {
			version: 'draft',
		},
	},
);

// Shows Nuxt's error page with the API's status: a 404 for a missing story, or a 401 for a wrong token.
if (!story.value) {
	const statusCode = error.value?.statusCode || 404;
	throw createError({
		statusCode,
		statusMessage: statusCode === 404 ? 'Story not found' : 'Could not load the story',
		fatal: true,
	});
}

useHead({ title: () => story.value?.name });
</script>

<template>
	<StoryblokBlock v-if="story" :block="story.content" />
</template>
