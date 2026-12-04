<script setup lang="ts">
defineProps<StoryblokBlockComponentProps<{ name?: string }>>();
</script>

<template>
  <!-- The globally registered directive, instead of the `editable` prop. -->
  <div v-editable="block" class="py-2" data-test="feature">
    <h1 class="text-lg">
      {{ block.name }}
    </h1>
  </div>
</template>
