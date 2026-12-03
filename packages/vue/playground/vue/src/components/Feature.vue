<script setup lang="ts">
import type { StoryblokBlockComponentProps } from "@storyblok/vue";

defineProps<StoryblokBlockComponentProps<{ name?: string }>>();
</script>

<template>
  <div v-editable="block" class="py-2" data-test="feature">
    <h1 class="text-lg">{{ block.name }}</h1>
  </div>
</template>
