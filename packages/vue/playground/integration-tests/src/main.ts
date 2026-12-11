import { createApp } from "vue";
import { StoryblokVue, createApiClient } from "@storyblok/vue";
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
      // Live updates inline resolved relations and links, and `FeaturedArticles`
      // reads `posts` as story objects, so the client inlines them too.
      inlineRelations: true,
      inlineLinks: true,
    }),
  })
  .component("EmojiRandomizer", EmojiRandomizer)
  .component("Feature", Feature)
  .component("FeaturedArticles", FeaturedArticles)
  .component("Grid", Grid)
  .component("Page", Page)
  .component("Teaser", Teaser)
  .mount("#app");
