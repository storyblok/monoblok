<script setup lang="ts">
defineProps({
  block: {
    type: Object,
    required: true,
  },
});
</script>

<template>
  <div v-editable="block" class="py-2" data-test="feature">
    <h1 class="text-lg">
      {{ block.name }}
    </h1>
  </div>
</template>
