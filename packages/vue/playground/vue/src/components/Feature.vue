<script setup lang="ts">
import type { StoryblokBlockData } from "@storyblok/vue";

defineProps<{ block: StoryblokBlockData & { name?: string } }>();

function featureMethod() {
  // eslint-disable-next-line no-console
  console.log("Hi from Feature.vue");
}

defineExpose({
  featureMethod,
});
</script>

<template>
  <div v-editable="block" class="py-2" data-test="feature">
    <h1 class="text-lg">{{ block.name }}</h1>
  </div>
</template>
