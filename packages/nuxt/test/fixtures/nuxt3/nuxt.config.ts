// A Nuxt 3 app with the Nuxt 3 directory layout: `pages/` and `storyblok/`
// sit in the project root, which is Nuxt 3's default `srcDir`.
export default defineNuxtConfig({
  modules: ["../../../src/module"],
  imports: {
    transform: {
      // See the playground's `nuxt.config.ts`.
      exclude: [/[\\/]packages[\\/][^\\/]+[\\/]dist[\\/]/],
    },
  },
  compatibilityDate: "2025-01-13",
});
