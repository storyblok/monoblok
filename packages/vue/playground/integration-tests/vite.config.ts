import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import basicSsl from "@vitejs/plugin-basic-ssl";
import { resolve } from "pathe";

// Falls back to the shared public demo space (the one playground/vue uses).
// The e2e suite depends on that space's `vue/test*` stories, so its Playwright
// config blanks the token. For `qa:editor`, export STORYBLOK_PREVIEW_TOKEN with
// the QA space's token, so `_uid`-addressed assertions find seeded content.
// The env token is read only in serve mode, so a build never inlines it.
const DEMO_ACCESS_TOKEN = "OurklwV5XsDJTIE1NJaD2wtt";

export default defineConfig(({ command }) => ({
  define: {
    "import.meta.env.VITE_STORYBLOK_ACCESS_TOKEN": JSON.stringify(
      (command === "serve" && process.env.STORYBLOK_PREVIEW_TOKEN) || DEMO_ACCESS_TOKEN,
    ),
  },
  plugins: [vue(), basicSsl()],
  resolve: {
    alias: {
      "@storyblok/vue": resolve(import.meta.dirname, "../../src/index.ts"),
    },
  },
  server: {
    // Fixed on purpose: the space's preview domain must match exactly, and
    // Vite silently serving the next free port would leave it pointed at
    // nothing, which looks like a dead bridge, not a port conflict.
    port: 5275,
    strictPort: true,
  },
}));
