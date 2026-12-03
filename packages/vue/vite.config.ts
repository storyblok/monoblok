import { defineConfig } from "vite-plus";
import Vue from "unplugin-vue/rolldown";

import pkg from "./package.json" with { type: "json" };

const banner = `/**\n * name: ${pkg.name}\n * (c) ${new Date().getFullYear()}\n * description: ${pkg.description}\n * author: ${pkg.author}\n */`;

export default defineConfig({
  pack: [
    {
      attw: { level: "error", profile: "esm-only" },
      banner,
      // Declarations come from vue-tsc so that `.vue` imports resolve.
      dts: { vue: true },
      entry: { index: "./src/index.ts" },
      format: ["esm"],
      // Stable chunk names, so the bundle size check can match chunks across builds.
      hash: false,
      outDir: "./dist",
      plugins: [Vue({ isProduction: true })],
      publint: true,
    },
  ],
});
