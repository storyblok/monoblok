import { defineConfig } from "vite-plus";

import pkg from "./package.json" with { type: "json" };

const banner = `/**\n * name: ${pkg.name}\n * (c) ${new Date().getFullYear()}\n * description: ${pkg.description}\n * author: ${pkg.author}\n */`;

export default defineConfig({
  pack: [
    {
      attw: { level: "error", profile: "esm-only" },
      banner,
      dts: true,
      entry: { index: "./src/index.ts" },
      // ESM only, per ADR-0024.
      format: ["esm"],
      outDir: "./dist",
      publint: true,
    },
  ],

  test: {
    globals: true,
    include: ["./src/**/*.test.ts"],
    coverage: {
      include: ["src"],
      reporter: ["text", "json", "html"],
      reportsDirectory: "./tests/unit/coverage",
    },
    environment: "jsdom",
  },
});
