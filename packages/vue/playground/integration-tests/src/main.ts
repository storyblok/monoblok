import { createApp } from "vue";
import { createApiClient } from "@storyblok/api-client";
import { StoryblokVue } from "@storyblok/vue";
import App from "./App.vue";
import EmojiRandomizer from "./components/EmojiRandomizer.vue";
import Feature from "./components/Feature.vue";
import FeaturedArticles from "./components/FeaturedArticles.vue";
import Grid from "./components/Grid.vue";
import Page from "./components/Page.vue";
import Teaser from "./components/Teaser.vue";

createApp(App)
  .use(StoryblokVue, {
    client: createApiClient({
      accessToken: import.meta.env.VITE_STORYBLOK_ACCESS_TOKEN,
      // `FeaturedArticles` reads `posts` as story objects, so the client must
      // inline the relations `resolve_relations` returns.
      inlineRelations: true,
    }),
  })
  .component("EmojiRandomizer", EmojiRandomizer)
  .component("Feature", Feature)
  .component("FeaturedArticles", FeaturedArticles)
  .component("Grid", Grid)
  .component("Page", Page)
  .component("Teaser", Teaser)
  .mount("#app");
