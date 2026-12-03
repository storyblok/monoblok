<script setup>
defineProps({ block: Object });
</script>

<template>
	<main v-editable="block">
		<StoryblokBlock
			v-for="nestedBlock in block.body"
			:key="nestedBlock._uid"
			:block="nestedBlock"
		/>
	</main>
</template>
