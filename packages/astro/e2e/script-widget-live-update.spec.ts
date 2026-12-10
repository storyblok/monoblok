import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

const PREVIEW_HANDLER_PATH = fileURLToPath(
  new URL("../src/live-preview/preview-handler.ts", import.meta.url),
);
// Vite's `/@fs/` prefix takes forward slashes, and a Windows path has no leading one.
const PREVIEW_HANDLER_URL = `/@fs/${PREVIEW_HANDLER_PATH.replaceAll("\\", "/").replace(/^\//, "")}`;
const EDITOR_QUERY = "?_storyblok=1&_storyblok_c=1&_storyblok_tk%5Bspace_id%5D=1";

// Drives the handler directly: the Visual Editor spec covers the real bridge.
test("live updates keep attributes that page scripts set on load", async ({ page }) => {
  await page.goto(`/script-widget-live-update${EDITOR_QUERY}`);
  const widgets = page.locator("section.carousel");
  await expect(widgets).toHaveCount(2);
  for (const widget of await widgets.all()) {
    await expect(widget).toHaveClass("carousel is-initialized");
  }

  // The server render of the edited story.
  await page.route("**/script-widget-live-update*", async (route) => {
    if (route.request().method() !== "POST") {
      return route.continue();
    }
    const response = await route.fetch({ method: "GET" });
    const body = (await response.text()).replaceAll("Old headline", "New headline");
    await route.fulfill({ response, body });
  });
  // Created after the page scripts ran, as `<StoryblokPreview>` does after its dynamic import.
  await page.evaluate(async (url) => {
    const { createPreviewHandler } = await import(url);
    await createPreviewHandler({ debounceMs: 0 }).handle({
      action: "input",
      story: { id: 1, content: { component: "page", _uid: "1" } },
    });
  }, PREVIEW_HANDLER_URL);

  for (const widget of await widgets.all()) {
    await expect(widget.locator("h2")).toHaveText("New headline");
    await expect(widget).toHaveClass("carousel is-initialized");
    await expect(widget).toHaveAttribute("aria-roledescription", "carousel");
  }
});
