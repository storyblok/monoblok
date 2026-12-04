<script setup lang="ts">
import StoryblokBlock from "../../../components/StoryblokBlock";
import type { StoryblokBlockComponentProps, StoryblokBlockData } from "../../../types";

defineProps<StoryblokBlockComponentProps<{ body?: StoryblokBlockData[] }>>();
</script>

<template>
  <div class="branch">
    <StoryblokBlock v-for="child in block.body" :key="child._uid" :block="child" />
  </div>
</template>
