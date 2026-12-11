import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    format: ["esm"],
    exports: true,
    sourcemap: true,
    dts: true,
    unbundle: true,
    attw: { level: "error", profile: "esm-only" },
    publint: true,
    // Ship the API reference in the tarball so coding agents can read it from
    // node_modules/@storyblok/live-preview/dist/docs/.
    copy: [{ from: "docs", to: "dist", flatten: false }],
  },
  test: {
    environment: "jsdom",
  },
});
