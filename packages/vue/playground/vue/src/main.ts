import { createApp } from "vue";
import { createStoryblok } from "@storyblok/vue";
import "./style.css";
import App from "./App.vue";
import { router } from "./router";
import EmojiRandomizer from "./components/EmojiRandomizer.vue";
import Feature from "./components/Feature.vue";
import Grid from "./components/Grid.vue";
import MyCustomFallback from "./components/MyCustomFallback.vue";
import Page from "./components/Page.vue";
import Teaser from "./components/Teaser.vue";

createApp(App)
  .use(
    createStoryblok({
      // Comment out a component to check the fallback.
      components: { Page, Teaser, Grid, Feature, EmojiRandomizer },
      fallback: MyCustomFallback,
    }),
  )
  .use(router)
  .mount("#app");
