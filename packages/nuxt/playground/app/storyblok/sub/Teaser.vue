<script setup lang="ts">
defineProps<StoryblokBlockComponentProps<{ headline?: string }>>();
</script>

<template>
  <div v-editable="block" class="py-8 mb-6 text-5xl font-bold text-center" data-test="teaser">
    {{ block.headline }}
  </div>
</template>
