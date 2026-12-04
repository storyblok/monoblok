<script setup lang="ts">
import StoryblokBlock from "../../components/StoryblokBlock";
import { provideStoryblokBlocks } from "../../registry";
import type { StoryblokBlockData } from "../../types";
import Fallback from "./Fallback.vue";

defineProps<{ block: StoryblokBlockData }>();
provideStoryblokBlocks({ components: { teaser: Fallback } });
</script>

<template>
  <StoryblokBlock :block="block" />
</template>
