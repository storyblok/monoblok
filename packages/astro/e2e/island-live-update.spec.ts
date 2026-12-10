import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

const PREVIEW_HANDLER_PATH = fileURLToPath(
  new URL("../src/live-preview/preview-handler.ts", import.meta.url),
);
// Vite's `/@fs/` prefix takes forward slashes, and a Windows path has no leading one.
const PREVIEW_HANDLER_URL = `/@fs/${PREVIEW_HANDLER_PATH.replaceAll("\\", "/").replace(/^\//, "")}`;

// Drives the handler directly: the Visual Editor spec covers the real bridge.
test("live updates hand new props to a hydrated island and keep its state", async ({ page }) => {
  await page.goto("/island-live-update");
  await expect(page.locator("astro-island")).not.toHaveAttribute("ssr");
  const plus = page.getByRole("button", { name: "+" });
  await plus.click();
  await plus.click();
  await expect(page.locator("pre")).toHaveText("2");

  // The server render of the edited story.
  let headline = "";
  await page.route("**/island-live-update", async (route) => {
    if (route.request().method() !== "POST") {
      return route.continue();
    }
    const response = await route.fetch({ method: "GET" });
    const body = (await response.text()).replaceAll("Old headline", headline);
    await route.fulfill({ response, body });
  });
  await page.evaluate(async (url) => {
    const { createPreviewHandler } = await import(url);
    Object.assign(window, { previewHandler: createPreviewHandler({ debounceMs: 0 }) });
  }, PREVIEW_HANDLER_URL);

  // Each keystroke is its own update: every one must reach the island.
  for (const [index, next] of ["New headline", "Newer headline"].entries()) {
    headline = next;
    await page.evaluate(() =>
      (
        window as unknown as { previewHandler: { handle: (event: unknown) => Promise<void> } }
      ).previewHandler.handle({
        action: "input",
        story: { id: 1, content: { component: "page", _uid: "1" } },
      }),
    );
    await expect(page.locator(".counter-message")).toHaveText(next);
    await expect(page.locator("pre")).toHaveText(String(2 + index));
    await plus.click();
    await expect(page.locator("pre")).toHaveText(String(3 + index));
  }
});
