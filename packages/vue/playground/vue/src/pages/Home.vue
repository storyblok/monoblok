<script setup lang="ts">
import { StoryblokBlock, useStoryblokState } from "@storyblok/vue";
import { client, version } from "../storyblok";

const { data } = await client.stories.get("vue", { query: { version } });
const story = useStoryblokState(data?.story);
</script>

<template>
  <div class="prose mx-auto">
    <StoryblokBlock :block="story?.content">
      <template #footer>
        <div class="text-center">&copy; Storyblok</div>
      </template>
    </StoryblokBlock>
  </div>
</template>
