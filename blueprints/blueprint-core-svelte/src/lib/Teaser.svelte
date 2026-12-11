<script>
	import { editableField } from '@storyblok/svelte';

	let { block, editable } = $props();
</script>

<div class="teaser" {...editable}>
	<h2 {...editableField('headline')}>{block.headline}</h2>
</div>
