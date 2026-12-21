<!-- eslint-disable no-console -->
<script setup>
import { createApiClient, onStoryblokEditorEvent, storyblokEditable } from "@storyblok/js";
import { computed, onMounted, ref } from "vue";

const client = createApiClient({ accessToken: "OurklwV5XsDJTIE1NJaD2wtt", throwOnError: true });

const { data: homeData } = await client.stories.get("js", {
  query: { version: "draft" },
});
const { data: testData } = await client.stories.get("js/testing-bridge-instances", {
  query: { version: "draft" },
});
console.log(testData);

const storyHome = ref(null);
storyHome.value = homeData.story;

const storyTest = ref(null);
storyTest.value = testData.story;

const homeEditable = computed(() => storyblokEditable(storyHome.value.content));
const testEditable = computed(() => storyblokEditable(storyTest.value.content));

onMounted(() => {
  onStoryblokEditorEvent((story) => {
    if (story.id === storyHome.value.id && story.content) {
      storyHome.value = story;
    }
  });
});
</script>

<template>
  <div>
    <div
      v-if="storyHome"
      :data-blok-c="homeEditable['data-blok-c']"
      :data-blok-uid="homeEditable['data-blok-uid']"
    >
      <h1>Headline: {{ storyHome.content.headline }}</h1>
    </div>
    <div
      v-if="storyTest"
      :data-blok-c="testEditable['data-blok-c']"
      :data-blok-uid="testEditable['data-blok-uid']"
    >
      <h1>Headline: {{ storyTest.content.headline }}</h1>
    </div>
  </div>
</template>
