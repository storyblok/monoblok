<script setup>
defineProps({
  block: {
    type: Object,
    required: true,
  },
});
</script>

<template>
  <div v-editable="block" class="px-6" data-test="page">
    <StoryblokBlock v-for="subBlock in block.body" :key="subBlock._uid" :block="subBlock" />
  </div>
</template>
