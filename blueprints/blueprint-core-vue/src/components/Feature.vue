<script setup>
defineProps({ block: Object });
</script>

<template>
  <div class="feature" v-editable="block">
    <span>{{ block.name }}</span>
  </div>
</template>
