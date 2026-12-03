<script setup lang="ts">
defineProps<StoryblokBlockComponentProps<{ body?: StoryblokBlockData[] }>>();
</script>

<template>
  <div v-editable="block" class="px-6" data-test="page">
    <StoryblokBlock v-for="child in block.body" :key="child._uid" :block="child" />
  </div>
</template>
