<script setup lang="ts">
defineProps<StoryblokBlockComponentProps<{ url?: { url?: string } }>>();
</script>

<template>
  <iframe
    v-editable="block"
    :src="block.url?.url"
    class="w-full aspect-video"
    frameborder="0"
  ></iframe>
</template>
