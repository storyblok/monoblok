<script setup>
import { StoryblokBlock } from '@storyblok/vue';

defineProps({ block: Object });
</script>

<template>
	<div class="page" v-editable="block">
		<StoryblokBlock
			v-for="nestedBlock in block.body"
			:key="nestedBlock._uid"
			:block="nestedBlock"
		/>
	</div>
</template>
