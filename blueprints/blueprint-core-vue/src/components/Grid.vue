<script setup>
defineProps({ block: Object });
</script>

<template>
	<div class="grid" v-editable="block">
		<StoryblokBlock
			v-for="nestedBlock in block.columns"
			:key="nestedBlock._uid"
			:block="nestedBlock"
		/>
	</div>
</template>
