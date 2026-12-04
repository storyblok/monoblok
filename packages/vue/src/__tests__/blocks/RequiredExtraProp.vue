<script setup lang="ts">
import type { StoryblokBlockComponentProps } from "../../types";

defineProps<StoryblokBlockComponentProps & { locale: string }>();
</script>

<template>
  <p>{{ locale }}</p>
</template>
