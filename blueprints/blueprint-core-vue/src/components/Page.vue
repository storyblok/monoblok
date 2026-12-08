<script setup>
defineProps({block: Object})
</script>

<template>
	<StoryblokBlock v-for="currentBlock in block.body":key="currentBlock._uid" :block="currentBlock" />
</template>