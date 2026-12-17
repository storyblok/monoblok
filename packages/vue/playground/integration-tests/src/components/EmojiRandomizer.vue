<script setup lang="ts">
import { ref } from "vue";
import type { StoryblokBlockData } from "@storyblok/vue";

defineProps<{ block: StoryblokBlockData & { label?: string } }>();

const emojis = ["😊", "🎉", "🚀", "✨", "🌈"];
const index = ref(0);
</script>

<template>
  <div v-editable="block" data-test="emoji-randomizer">
    <span>{{ emojis[index] }}</span>
    <button type="button" @click="index = (index + 1) % emojis.length">
      {{ block.label || "Randomize Emoji" }}
    </button>
  </div>
</template>
