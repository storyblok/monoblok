<script setup lang="ts">
import StoryView from "./StoryView.vue";

const slug = window.location.pathname.replace(/^\/|\/$/g, "") || "home";
</script>

<template>
  <main>
    <h1>Welcome to the Vue integration tests</h1>
    <Suspense>
      <StoryView :slug="slug" />
    </Suspense>
  </main>
</template>
