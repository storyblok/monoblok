<script setup lang="ts">
import type { StoryblokBlockData } from "../types";

export interface StoryblokFallbackComponentProps {
  block?: StoryblokBlockData;
  /** Set instead of `block` when the deprecated `StoryblokComponent` renders the fallback. */
  blok?: StoryblokBlockData;
}
defineProps<StoryblokFallbackComponentProps>();
</script>

<template>
  <div class="fallback-component">
    <p>
      Component could not be found for block
      <span class="component">{{ (block ?? blok)?.component }}</span
      >! Is it configured correctly?
    </p>
  </div>
</template>

<style scoped>
.fallback-component {
  display: inline-flex;
  background-color: #eff1f3;
  text-align: center;
  padding: 15px 30px;
  border-radius: 5px;
}
span.component {
  color: #00b3b0;
  font-weight: bold;
}
</style>
