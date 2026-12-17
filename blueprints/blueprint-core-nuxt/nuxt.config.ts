import mkcert from "vite-plugin-mkcert";

export default defineNuxtConfig({
  compatibilityDate: "2026-01-13",
  devtools: { enabled: false },
  modules: ["@storyblok/nuxt"],

  storyblok: {
    clientOptions: {
      accessToken: process.env.STORYBLOK_DELIVERY_API_TOKEN,
      /** Set the correct region for your space. Learn more: https://www.storyblok.com/docs/libraries/js/content-delivery-api-client */
      region: process.env.STORYBLOK_REGION || "eu",
      /** The following code is only required when creating a Storyblok space directly via the Blueprints feature. */
      baseUrl: process.env.STORYBLOK_API_BASE_URL
        ? new URL(process.env.STORYBLOK_API_BASE_URL).origin
        : undefined,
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
