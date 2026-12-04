<script setup lang="ts">
defineProps<StoryblokBlockComponentProps<{ headline: string }>>();
</script>

<template>
  <h2 data-test="teaser">{{ block.headline }}</h2>
</template>
