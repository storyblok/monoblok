<script setup lang="ts">
import type { StoryblokBlockData } from "../../types";

defineProps<{ block: StoryblokBlockData }>();
</script>

<template>
  <div data-test="custom-fallback">Custom fallback for {{ block.component }}</div>
</template>
