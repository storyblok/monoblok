import adapter from "@sveltejs/adapter-auto";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";
import { resolve } from "pathe";
import basicSsl from "@vitejs/plugin-basic-ssl";

export default defineConfig({
  // The root defaults to the cwd. Pin it so tools that load this config from another directory (e.g.
  // the package directory) still resolve this app.
  root: import.meta.dirname,
  plugins: [sveltekit({ adapter: adapter() }), basicSsl()],
  resolve: {
    alias: {
      "@storyblok/svelte": resolve(import.meta.dirname, "../../src/lib/index.ts"),
    },
  },
});
