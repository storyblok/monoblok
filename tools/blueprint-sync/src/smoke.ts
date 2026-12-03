// Playwright spec, run by `verify` through ../playwright.config.ts.
import { expect, test } from "@playwright/test";

import { loadConfig } from "./config.ts";

const blueprint = process.env.BLUEPRINT ?? "";
const config = await loadConfig(blueprint);
// The name of the demo space's home story, which every blueprint uses as the page title.
const title = "Home";

test(`${blueprint} server-renders the demo story`, async ({ request }) => {
  test.skip(!config.serverRendered, "client-rendered blueprint");
  const html = await (await request.get("/")).text();
  for (const text of config.expect) {
    expect(html).toContain(text);
  }
  // Exactly one title: a second one, such as a fallback, could win over the story's.
  expect(html.match(/<title>.*?<\/title>/g)).toEqual([`<title>${title}</title>`]);
});

test(`${blueprint} renders the demo story without errors`, async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") {
      errors.push(`console.error: ${message.text()}`);
    }
  });

  try {
    await page.goto("/");
    if (config.ready) {
      await page.waitForFunction(config.ready);
    }
    for (const text of config.expect) {
      await expect(page.getByText(text, { exact: true }).first()).toBeVisible();
    }
    await expect(page).toHaveTitle(title);
    await expect(page.locator("title")).toHaveCount(1);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
  } finally {
    // A missing text usually has its cause here, such as a rejected token.
    if (errors.length > 0) {
      console.error(errors.join("\n"));
    }
  }
  expect(errors).toEqual([]);
});

test(`${blueprint} titles a missing story`, async ({ page, request }) => {
  if (config.serverRendered) {
    expect((await request.get("/does-not-exist")).status()).toBe(404);
  }
  await page.goto("/does-not-exist");
  await expect(page).toHaveTitle(/found|failed/i);
});
