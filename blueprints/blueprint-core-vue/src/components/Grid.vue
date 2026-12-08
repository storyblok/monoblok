<script setup>
defineProps({ block: Object });
</script>

<template>
  <div class="grid" v-editable="block">
    <StoryblokBlock
      v-for="currentBlock in block.columns"
      :key="currentBlock._uid"
      :block="currentBlock"
      v-editable="currentBlock"
    />
  </div>
</template>
