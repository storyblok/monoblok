<script setup>
defineProps({ block: Object });
</script>

<template>
  <div class="teaser" v-editable="block">
    <h2>{{ block.headline }}</h2>
  </div>
</template>
