<script setup lang="ts">
import type { SbBlokData } from "@storyblok/vue";

type Article = { name: string; full_slug: string };

defineProps<{ blok: SbBlokData & { heading?: string; posts?: Article[] } }>();
</script>

<template>
  <section v-editable="blok" data-test="featured-articles">
    <h2>{{ blok.heading }}</h2>
    <p v-for="post in blok.posts ?? []" :key="post.full_slug" class="post-title">
      {{ post.name }}
    </p>
  </section>
</template>
