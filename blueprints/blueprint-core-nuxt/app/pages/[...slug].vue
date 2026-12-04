<script setup>
const slug = useRoute().params.slug;
const path = slug && slug.length > 0 ? slug.join('/') : 'home';

const apiClient = useStoryblokClient();
const { data, error } = await useAsyncData(`story:${path}`, async () => {
	const { data, error } = await apiClient.stories.get(path, {
		query: { version: 'draft' },
	});
	// Nuxt turns any other error thrown here into a 500 on the server, so pass on the API's status,
	// such as 404 for a missing story.
	if (!data) {
		throw createError({
			status: error?.response.status || 502,
			statusText: error?.message,
		});
	}
	return data.story;
});

// Shows Nuxt's error page with the API's status.
if (error.value) {
	throw createError({
		status: error.value.status,
		statusText: error.value.statusText,
		fatal: true,
	});
}

// Takes Visual Editor updates for this story.
const story = useStoryblokState(data);

useHead({ title: () => story.value?.name });
</script>

<template>
	<StoryblokBlock v-if="story" :block="story.content" />
</template>
