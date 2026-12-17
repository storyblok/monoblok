<script setup>
defineProps({ blok: Object });
</script>

<template>
	<div class="feature" v-editable="blok">
		<span v-bind="editableField('name')">{{ blok.name }}</span>
	</div>
</template>
