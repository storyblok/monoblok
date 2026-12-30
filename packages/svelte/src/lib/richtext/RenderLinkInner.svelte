<script lang="ts">
  import type { StoryblokRichTextMarkWithKey, StoryblokRichTextNodeWithKey } from '@storyblok/richtext';

  import type { StoryblokSvelteRichTextRenderContext } from '../richtext-helpers';
  import RenderNode from './RenderNode.svelte';

  type TextNode = Extract<StoryblokRichTextNodeWithKey, { type: 'text' }>;

  type Props = {
    nodes: TextNode[];
    options: StoryblokSvelteRichTextRenderContext;
  };

  const { nodes, options }: Props = $props();

  function withoutLinkMark(node: TextNode): TextNode {
    const marks: StoryblokRichTextMarkWithKey[] | undefined = node.marks;
    return { ...node, marks: marks?.filter(mark => mark.type !== 'link') };
  }
</script>

{#each nodes as node (node._key)}
  <!-- Through `RenderNode`, so a custom text component applies inside links too. -->
  <RenderNode node={withoutLinkMark(node)} {options} />
{/each}
