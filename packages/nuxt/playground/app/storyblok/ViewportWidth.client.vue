<script setup lang="ts">
defineProps<StoryblokBlockComponentProps>();

// Reads `window` in `setup`, so this block must never run during SSR.
const width = window.innerWidth;
</script>

<template>
  <p data-test="viewport-width">{{ width }}px</p>
</template>
