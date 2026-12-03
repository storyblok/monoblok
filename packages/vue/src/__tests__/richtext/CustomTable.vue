<script setup lang="ts">
import { splitTableRows } from "@storyblok/richtext";
import type { StoryblokVueRichTextProps } from "../../index.ts";
import { StoryblokRichText } from "../../index.ts";

const props = defineProps<StoryblokVueRichTextProps["table"]>();
const { headerRows, bodyRows } = splitTableRows(props.content);
</script>

<template>
  <table class="custom-table">
    <thead>
      <StoryblokRichText :document="headerRows" :components="props.context?.components" />
    </thead>
    <tbody>
      <StoryblokRichText :document="bodyRows" :components="props.context?.components" />
    </tbody>
  </table>
</template>
