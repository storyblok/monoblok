<script setup lang="ts">
// Static content, so the test needs no Storyblok space.
const block: StoryblokBlockData = {
  _uid: "page",
  component: "page",
  body: [
    { _uid: "teaser", component: "teaser", headline: "Hello from Nuxt 3" },
    { _uid: "viewport", component: "viewport_width" },
  ],
};
</script>

<template>
  <p data-test="nuxt-version">{{ useNuxtApp().versions.nuxt }}</p>
  <StoryblokBlock :block="block" />
</template>
