<script setup lang="ts">
defineProps({
  block: {
    type: Object,
    required: true,
  },
});
</script>

<template>
  <div v-editable="block" class="flex py-8 mb-6" data-test="grid">
    <div v-for="subBlock in block.columns" :key="subBlock._uid" class="flex-auto px-6">
      <StoryblokBlock :block="subBlock" />
    </div>
  </div>
</template>
