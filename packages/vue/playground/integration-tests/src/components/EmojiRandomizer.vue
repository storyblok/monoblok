<script setup lang="ts">
import { ref } from "vue";
import type { SbBlokData } from "@storyblok/vue";

defineProps<{ blok: SbBlokData & { label?: string } }>();

const emojis = ["😊", "🎉", "🚀", "✨", "🌈"];
const index = ref(0);
</script>

<template>
  <div v-editable="blok" data-test="emoji-randomizer">
    <span>{{ emojis[index] }}</span>
    <button type="button" @click="index = (index + 1) % emojis.length">
      {{ blok.label || "Randomize Emoji" }}
    </button>
  </div>
</template>
