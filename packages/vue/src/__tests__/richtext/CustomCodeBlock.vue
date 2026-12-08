<script setup lang="ts">
import type { StoryblokVueRichTextProps } from "../../index.ts";

const props = defineProps<StoryblokVueRichTextProps["code_block"]>();

const lang = props?.attrs?.class ?? "";
</script>

<template>
  <pre :class="`language-${lang}`"><code :data-lang="lang"><slot></slot></code></pre>
</template>
