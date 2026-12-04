import { markRaw } from "vue";
import type { Plugin } from "vue";

import StoryblokBlock from "./components/StoryblokBlock";
import { indexComponents, STORYBLOK_REGISTRY_KEY } from "./registry";
import { vEditable } from "./storyblok-editable";
import type { StoryblokBlocksOptions } from "./types";

/**
 * Creates the Vue plugin that registers the components rendering Storyblok
 * blocks for the whole app. `StoryblokBlock` and `StoryblokRichText` read
 * them from anywhere in the component tree. It also registers
 * `StoryblokBlock` as a global component and `v-editable` as a global
 * directive, unless the app already has ones with those names.
 *
 * State lives on the app instance, so it is safe to create one app per
 * request during SSR.
 *
 * @example
 * ```ts
 * import { createApp, defineAsyncComponent } from "vue";
 * import { createStoryblok } from "@storyblok/vue";
 * import Page from "./blocks/Page.vue";
 *
 * createApp(App)
 *   .use(
 *     createStoryblok({
 *       components: {
 *         page: Page,
 *         teaser: defineAsyncComponent(() => import("./blocks/Teaser.vue")),
 *       },
 *       fallback: Fallback,
 *     }),
 *   )
 *   .mount("#app");
 * ```
 */
export function createStoryblok(options: StoryblokBlocksOptions = {}): Plugin {
  return {
    install(app) {
      // The Nuxt module registers it too when `componentsDir` is `false`.
      if (!app.directive("editable")) app.directive("editable", vEditable);
      // Block components render nested blocks without importing it, as in v11.
      if (!app.component("StoryblokBlock")) app.component("StoryblokBlock", StoryblokBlock);
      app.provide(STORYBLOK_REGISTRY_KEY, {
        components: indexComponents(options.components),
        fallback: options.fallback && markRaw(options.fallback),
        warnings: options.warnings ?? true,
      });
    },
  };
}

// `createStoryblok` registers `StoryblokBlock` globally. Declaring it lets
// vue-tsc and IDEs type-check it in templates that don't import it.
declare module "vue" {
  export interface GlobalComponents {
    StoryblokBlock: typeof StoryblokBlock;
  }
}
