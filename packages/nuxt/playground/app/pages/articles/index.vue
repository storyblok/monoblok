<script setup lang="ts">
const client = useStoryblokClient();

const { data: articles } = await useAsyncData("articles", async () => {
  const { data } = await client.stories.list({
    query: { version: "draft", starts_with: "vue/articles", is_startpage: false },
    throwOnError: true,
  });
  return data.stories;
});
</script>

<template>
  <div class="container mx-auto">
    <h1>Articles</h1>
    <p>Here are some articles</p>
    <div class="pt-24">
      <NuxtLink v-for="article in articles" :key="article.uuid" :to="`/articles/${article.slug}`">
        <h2>{{ article.name }}</h2>
      </NuxtLink>
    </div>
  </div>
</template>
