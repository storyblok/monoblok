<script setup lang="ts">
import StoryView from "./StoryView.vue";

// No router: the path is the story slug, and `/` is the `home` story.
const slug = window.location.pathname.replace(/^\/|\/$/g, "") || "home";
</script>

<template>
  <main data-test="root">
    <Suspense>
      <StoryView :slug="slug" />
    </Suspense>
  </main>
</template>
