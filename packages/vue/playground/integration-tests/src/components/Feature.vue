<script setup lang="ts">
import type { SbBlokData } from "@storyblok/vue";

defineProps<{ blok: SbBlokData & { name?: string } }>();
</script>

<template>
  <article v-editable="blok" data-test="feature">{{ blok.name }}</article>
</template>
