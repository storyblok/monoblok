import mkcert from "vite-plugin-mkcert";

export default defineNuxtConfig({
  compatibilityDate: "2026-01-13",
  devtools: { enabled: false },
  modules: ["@storyblok/nuxt"],

  // Blocks in `app/storyblok/` are registered automatically.
  storyblok: {},

  // Read by `app/composables/useStoryblokClient.js`. Overridable at runtime with
  // NUXT_PUBLIC_STORYBLOK_ACCESS_TOKEN, NUXT_PUBLIC_STORYBLOK_REGION and NUXT_PUBLIC_STORYBLOK_API_BASE_URL.
  runtimeConfig: {
    public: {
      storyblokAccessToken: process.env.STORYBLOK_DELIVERY_API_TOKEN,
      /** Set the correct region for your space. Learn more: https://www.storyblok.com/docs/libraries/js/content-delivery-api-client */
      storyblokRegion: process.env.STORYBLOK_REGION || "eu",
      /** The following is only required when creating a Storyblok space directly via the Blueprints feature. */
      storyblokApiBaseUrl: process.env.STORYBLOK_API_BASE_URL,
    },
  },

  app: {
    head: {
      htmlAttrs: { lang: "en" },
      title: "Storyblok & Nuxt",
      link: [
        {
          rel: "stylesheet",
          href: "https://a.storyblok.com/f/212319/x/e6ccda03b8/blueprint-blank.css",
        },
      ],
    },
  },

  ssr: true,

  devServer: {
    https: true,
  },

  vite: {
    plugins: [mkcert()],
  },
});
