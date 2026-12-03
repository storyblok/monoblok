<script setup lang="ts">
import { NuxtLink } from "#components";

const { story } = await useStory("vue/test-richtext");
const richText = computed(() => {
  const field = story.value?.content?.richText;
  return isRichTextDoc(field) ? field : undefined;
});

const components: StoryblokVueRichTextComponentMap = {
  link: ({ attrs }, { slots }) => {
    if (attrs?.linktype === "story") {
      return h(NuxtLink, { to: attrs.href ?? "#" }, { default: () => slots.default?.() });
    }

    return h(
      "a",
      {
        href: attrs?.href,
        target: attrs?.target,
        rel: attrs?.target === "_blank" ? "noopener noreferrer" : undefined,
      },
      slots.default?.(),
    );
  },
};
</script>

<template>
  <StoryblokRichText :document="richText" :components="components" />
</template>
