import { expect, test } from "@playwright/test";

test.describe("@storyblok/vue", () => {
  test("should render the story's blocks with editable attributes", async ({ page }) => {
    await page.goto("/");

    // `data-blok-c` comes from the block's `_editable` data, so this targets
    // the block itself without depending on its content.
    const teaser = page.locator('article[data-blok-c*=\'"name":"teaser"\']').first();
    await expect(teaser).toHaveText(/\S+/);
  });
});
