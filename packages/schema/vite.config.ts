import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: {
      index: "./src/index.ts",
      "internal/codegen": "./src/codegen/internal.ts",
      "field-plugins/index": "./src/field-plugins/index.ts",
    },
    format: ["esm"],
    outDir: "./dist",
    sourcemap: true,
    clean: true,
    dts: true,
    attw: { level: "error", profile: "esm-only" },
    exports: true,
    publint: true,
    unbundle: true,
  },
  test: {
    environment: "node",
    typecheck: {
      enabled: true,
    },
  },
});
