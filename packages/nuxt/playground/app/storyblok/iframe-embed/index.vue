<script setup lang="ts">
defineProps({
  block: {
    type: Object,
    required: true,
  },
});
</script>

<template>
  <iframe :src="block.url.url" class="w-full aspect-video" frameborder="0"></iframe>
</template>
