<script setup lang="ts">
import type { StoryblokBlockComponentProps } from "../../types";

defineProps<StoryblokBlockComponentProps<{ headline?: string }> & { locale?: string }>();
</script>

<template>
  <h2 v-editable="block" :data-locale="locale">{{ block.headline }}<slot /></h2>
</template>
