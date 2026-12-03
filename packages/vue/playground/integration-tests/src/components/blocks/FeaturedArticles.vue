<script setup lang="ts">
import type { StoryblokBlockComponentProps } from "@storyblok/vue";

type Article = { name: string; full_slug: string };

defineProps<StoryblokBlockComponentProps<{ heading?: string; posts?: Article[] }>>();
</script>

<template>
  <section v-editable="block">
    <h2>{{ block.heading }}</h2>
    <p v-for="post in block.posts ?? []" :key="post.full_slug" class="post-title">
      {{ post.name }}
    </p>
  </section>
</template>
