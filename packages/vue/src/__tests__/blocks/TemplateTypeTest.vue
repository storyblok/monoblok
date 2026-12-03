<script setup lang="ts">
import StoryblokBlock from "../../components/StoryblokBlock";
import StoryblokRichText from "../../components/StoryblokRichText.vue";

const block = { component: "teaser" };
const document = { type: "doc" as const, content: [] };
</script>

<template>
  <StoryblokBlock :block="block" locale="fr" />
  <!-- @vue-expect-error block must be block data -->
  <StoryblokBlock :block="'x'" />

  <StoryblokRichText :document="document" optimize-image />
</template>
