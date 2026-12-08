<script setup lang="ts">
import type { StoryblokBlockData } from "../../types";

defineProps<{ block: StoryblokBlockData }>();
</script>

<template>
  <article data-test="teaser">Teaser works</article>
</template>
