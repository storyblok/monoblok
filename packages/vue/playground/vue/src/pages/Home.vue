<script setup lang="ts">
import { onMounted, ref } from "vue";
import type { StoryblokStory } from "@storyblok/vue";
import { useStoryblokClient, useStoryblokBridge } from "@storyblok/vue";

const version = import.meta.env.MODE === "production" ? "published" : "draft";

const storyblokClient = useStoryblokClient();
const { data } = await storyblokClient.stories.get("vue", {
  query: { version },
});

const story = ref<StoryblokStory | null>(data?.story ?? null);
// eslint-disable-next-line no-console
console.log(story.value);

onMounted(() => {
  if (!story.value) {
    return;
  }
  useStoryblokBridge(story.value.id, (edited) => {
    if (story.value && edited.content) {
      story.value = { ...story.value, content: edited.content };
    }
  });
});
</script>

<template>
  <div class="prose mx-auto">
    <StoryblokBlock v-if="story" :block="story.content">
      <template #footer>
        <div class="text-center">&copy; Storyblok</div>
      </template>
    </StoryblokBlock>
  </div>
</template>
