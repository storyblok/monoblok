import { defineConfig } from "vite-plus";

export default defineConfig({
  test: {
    include: ["./test/e2e/**/*.test.ts"],
    // Booting the playground's dev server takes a while.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // Run `@nuxt/test-utils` through Vite so its `vitest` import resolves to the runner's own copy.
    server: { deps: { inline: ["@nuxt/test-utils"] } },
  },
});
