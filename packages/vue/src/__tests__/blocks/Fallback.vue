<script setup lang="ts">
import type { StoryblokBlockComponentProps } from "../../types";

defineProps<StoryblokBlockComponentProps>();
</script>

<template>
  <p class="fallback">{{ block.component }}</p>
</template>
