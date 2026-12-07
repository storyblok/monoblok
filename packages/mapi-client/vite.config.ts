import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: ["./src/index.ts"],
    format: ["esm"],
    globalName: "StoryblokManagementApiClient",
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
  },
});
