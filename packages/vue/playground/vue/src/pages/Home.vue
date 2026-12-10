<script setup lang="ts">
import { useStoryblok } from "@storyblok/vue";

const version = import.meta.env.MODE === "production" ? "published" : "draft";

const story = await useStoryblok("vue", { version });
</script>

<template>
  <div class="prose mx-auto">
    <StoryblokBlock :block="story.content">
      <template #footer>
        <div class="text-center">&copy; Storyblok</div>
      </template>
    </StoryblokBlock>
  </div>
</template>
