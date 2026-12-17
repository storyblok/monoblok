<script setup>
defineProps({ block: Object });
</script>

<template>
	<main v-editable="block">
		<StoryblokBlock
			v-for="currentBlock in block.body"
			:key="currentBlock._uid"
			:block="currentBlock"
		/>
	</main>
</template>
