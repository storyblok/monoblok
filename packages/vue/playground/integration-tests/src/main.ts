import { createApp } from "vue";
import { createStoryblok } from "@storyblok/vue";
import App from "./App.vue";
import Feature from "./components/blocks/Feature.vue";
import FeaturedArticles from "./components/blocks/FeaturedArticles.vue";
import Grid from "./components/blocks/Grid.vue";
import Page from "./components/blocks/Page.vue";
import Teaser from "./components/blocks/Teaser.vue";

createApp(App)
  .use(createStoryblok({ components: { Page, Teaser, Grid, Feature, FeaturedArticles } }))
  .mount("#app");
