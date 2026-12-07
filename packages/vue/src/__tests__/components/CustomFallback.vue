<script setup lang="ts">
import type { SbBlokData } from "../../types";

defineProps<{ blok: SbBlokData }>();
</script>

<template>
  <div data-test="custom-fallback">Custom fallback for {{ blok.component }}</div>
</template>
