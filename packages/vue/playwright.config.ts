import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  reporter: "list",
  use: {
    baseURL: "https://localhost:5275",
    ignoreHTTPSErrors: true,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "pnpm run qa:dev",
    // The e2e specs assert on the demo space's `vue/test*` stories. Blank the
    // QA token so the playground falls back to the demo space, and never reuse
    // a running server, which may have been started with the QA token.
    env: { STORYBLOK_PREVIEW_TOKEN: "" },
    ignoreHTTPSErrors: true,
    reuseExistingServer: false,
    timeout: 120_000,
    url: "https://localhost:5275/",
  },
});
