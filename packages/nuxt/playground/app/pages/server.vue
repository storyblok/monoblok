<script setup lang="ts">
// Fetched by a server route, so the token stays in the private runtime config.
const { data, pending, error } = await useFetch("/api/story");
const story = useStoryblokState(() => data.value?.story);
</script>

<template>
  <div>
    <div v-if="pending">Loading...</div>
    <div v-else-if="error">Error: {{ error.message }}</div>
    <div v-else data-test="server-story">{{ story?.name }}</div>
  </div>
</template>
