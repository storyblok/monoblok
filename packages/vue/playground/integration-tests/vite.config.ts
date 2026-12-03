import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { resolve } from "pathe";
import mkcert from "vite-plugin-mkcert";

export default defineConfig({
  define: {
    "import.meta.env.STORYBLOK_PREVIEW_TOKEN": JSON.stringify(process.env.STORYBLOK_PREVIEW_TOKEN),
  },
  plugins: [vue(), mkcert()],
  resolve: {
    alias: {
      "@storyblok/vue": resolve(import.meta.dirname, "../../src/index.ts"),
    },
  },
});
