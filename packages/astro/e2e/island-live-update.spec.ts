import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

const PREVIEW_HANDLER_URL = `/@fs${fileURLToPath(new URL("../src/live-preview/preview-handler.ts", import.meta.url))}`;

// Drives the handler directly: the Visual Editor spec covers the real bridge.
test("a live update hands new props to a hydrated island and keeps its state", async ({ page }) => {
  await page.goto("/island-live-update");
  await expect(page.locator("astro-island")).not.toHaveAttribute("ssr");
  const plus = page.getByRole("button", { name: "+" });
  await plus.click();
  await plus.click();
  await expect(page.locator("pre")).toHaveText("2");

  // The server render of the edited story.
  await page.route("**/island-live-update", async (route) => {
    if (route.request().method() !== "POST") {
      return route.continue();
    }
    const response = await route.fetch({ method: "GET" });
    const body = (await response.text()).replaceAll("Old headline", "New headline");
    await route.fulfill({ response, body });
  });
  await page.evaluate(async (url) => {
    const { createPreviewHandler } = await import(url);
    await createPreviewHandler({ debounceMs: 0 }).handle({
      action: "input",
      story: { id: 1, content: { component: "page", _uid: "1" } },
    });
  }, PREVIEW_HANDLER_URL);

  await expect(page.locator(".counter-message")).toHaveText("New headline");
  await expect(page.locator("pre")).toHaveText("2");
  await plus.click();
  await expect(page.locator("pre")).toHaveText("3");
});
