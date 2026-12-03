<script setup lang="ts">
defineProps<StoryblokBlockComponentProps<{ body: StoryblokBlockData[] }>>();
</script>

<template>
  <main v-editable="block" data-test="page">
    <StoryblokBlock v-for="child in block.body" :key="child._uid" :block="child" />
  </main>
</template>
