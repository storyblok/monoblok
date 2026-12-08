<script setup lang="ts">
import type { StoryblokVueRichTextProps } from "../../index.ts";

const props = defineProps<StoryblokVueRichTextProps["text"]>();
const data = props.context?.data as { prefix: string } | undefined;
const prefix = data?.prefix ?? "";
</script>

<template>{{ prefix }} {{ text.toUpperCase() }}</template>
