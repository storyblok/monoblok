import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["./test/e2e/**/*.test.ts"],
    // Booting the playground's dev server takes a while.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // Each file boots a dev server; in parallel they fight over the HMR port.
    fileParallelism: false,
  },
});
