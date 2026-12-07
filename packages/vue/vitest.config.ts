import { defineConfig } from "vitest/config";
import vue from "@vitejs/plugin-vue";

export default defineConfig({
  plugins: [vue()],
  test: {
    environment: "jsdom",
    // Playwright owns `e2e/` and `test/visual-editor/`.
    include: ["src/**/*.test.ts"],
  },
});
