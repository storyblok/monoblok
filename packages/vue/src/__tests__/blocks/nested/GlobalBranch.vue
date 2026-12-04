<script setup lang="ts">
import type { StoryblokBlockComponentProps, StoryblokBlockData } from "../../../types";

defineProps<StoryblokBlockComponentProps<{ body?: StoryblokBlockData[] }>>();
</script>

<!-- Renders nested blocks through the globally registered `StoryblokBlock`, without importing it. -->
<template>
  <div class="global-branch">
    <StoryblokBlock v-for="child in block.body" :key="child._uid" :block="child" />
    <!-- @vue-expect-error The global declaration types the `block` prop. -->
    <StoryblokBlock v-if="false" :block="'not a block'" />
  </div>
</template>
