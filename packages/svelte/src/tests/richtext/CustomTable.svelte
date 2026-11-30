<script lang="ts">
  import { splitTableRows } from '@storyblok/richtext';

  import type { StoryblokSvelteRichTextProps } from '../../lib';
  import StoryblokRichText from '../../lib/components/StoryblokRichText.svelte';

  const { content, context }: StoryblokSvelteRichTextProps<'table'> = $props();
  const { headerRows, bodyRows } = $derived(splitTableRows(content));
</script>

<table class="custom-table">

  {#if headerRows.length > 0}
    <thead>
      {#each headerRows as row (row._key)}<StoryblokRichText document={row} {...context} />{/each}
    </thead>
  {/if}{#if bodyRows.length > 0}
    <tbody>
      {#each bodyRows as row (row._key)}<StoryblokRichText document={row} {...context} />{/each}
    </tbody>
  {/if}
</table>
