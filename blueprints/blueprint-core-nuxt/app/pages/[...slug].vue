<script setup>
const slug = useRoute().params.slug;

const { story, error } = await useAsyncStoryblok(
	slug && slug.length > 0 ? slug.join('/') : 'home',
	{
		api: {
			version: 'draft',
		},
		bridge: {},
	},
);

// Shows Nuxt's error page with the API's status code, such as 404 for a missing story.
if (error.value) {
	throw createError({
		statusCode: error.value.statusCode,
		statusMessage: error.value.message,
		fatal: true,
	});
}

useHead({ title: () => story.value?.name });
</script>

<template>
	<StoryblokComponent v-if="story" :blok="story.content" />
</template>
