import { defineConfig, type Plugin } from "vitest/config";
import adapter from "@sveltejs/adapter-auto";
import { sveltekit } from "@sveltejs/kit/vite";
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";
import dts from "vite-plugin-dts";

export default defineConfig({
  plugins: [
    dts({ insertTypesEntry: true, exclude: "**/*.spec.ts" }),
    sveltekit({
      adapter: adapter(),
      preprocess: vitePreprocess(),
      compilerOptions: { preserveWhitespace: false },
    }),
  ] as Plugin[],

  test: {
    environment: "jsdom",
    include: ["./src/tests/**/*", "./src/**/*.spec.ts"],
    exclude: ["./src/tests/richtext/**/*", "./src/tests/blocks/**/*", "./src/tests/types/**/*"],
  },
  resolve: process.env.VITEST
    ? {
        conditions: ["browser"],
      }
    : undefined,
});
