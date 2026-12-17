<script setup lang="ts">
const { data, pending, error } = await useFetch("/api/test");

onMounted(() => {
  const story = data.value?.story;
  if (story) {
    useStoryblokBridge(story.id, (edited) => {
      // Replace the entire object for compatibility with both Nuxt 3 ref and Nuxt 4 shallowRef
      data.value = {
        ...data.value,
        story: { ...story, content: edited.content ?? story.content },
      };
    });
  }
});
</script>

<template>
  <div>
    <div v-if="pending">Loading...</div>
    <div v-else-if="error">Error: {{ error.message }}</div>
    <div v-else>
      <StoryblokBlock v-if="data?.story" :block="data.story.content" />
    </div>
  </div>
</template>
