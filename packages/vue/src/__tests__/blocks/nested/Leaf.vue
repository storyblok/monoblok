<script setup lang="ts">
import type { StoryblokBlockComponentProps } from "../../../types";

defineProps<StoryblokBlockComponentProps<{ text?: string }>>();
</script>

<template>
  <span class="leaf">{{ block.text }}</span>
</template>
