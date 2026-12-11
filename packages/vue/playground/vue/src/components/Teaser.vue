<script setup lang="ts">
import type { StoryblokBlockData } from "@storyblok/vue";

defineProps<{ block: StoryblokBlockData & { headline?: string } }>();
</script>

<template>
  <div
    v-editable="block"
    :cat="$attrs.cat"
    class="py-8 mb-6 text-5xl font-bold text-center"
    data-test="teaser"
  >
    {{ block.headline }}
  </div>
</template>
