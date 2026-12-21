import { defineConfig, devices } from "@playwright/test";

// Not Vite's default port: CI runs the e2e tests of several packages in parallel.
const url = "http://localhost:5276";

export default defineConfig({
  testDir: "./e2e",
  reporter: "list",
  use: {
    baseURL: url,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "pnpm run playground --port 5276 --strictPort",
    // Don't reuse a server on this port, e.g. another worktree's playground.
    reuseExistingServer: false,
    timeout: 120_000,
    url,
  },
});
