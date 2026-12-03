<script setup lang="ts">
// Static content: a `.client.vue` block that only renders in the browser.
const block = { _uid: "viewport", component: "viewport_width" };
</script>

<template>
  <div data-test="client-only-page">
    <StoryblokBlock :block="block" />
  </div>
</template>
