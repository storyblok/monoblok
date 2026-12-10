<script>
	import { editableField } from '@storyblok/svelte';

	let { block, editable } = $props();
</script>

<div class="feature" {...editable}>
	<span {...editableField('name')}>{block.name}</span>
</div>
