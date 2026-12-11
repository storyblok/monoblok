import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

// Runs against the integration-tests playground and the public demo space, so
// it covers `useStoryblok`, `StoryblokBlock` and `StoryblokRichText`
// through a real bundler, browser and API. Behaviour that needs neither lives
// in the unit tests under `src/`.
test.describe("@storyblok/vue", () => {
  test.describe("useStoryblok and StoryblokBlock", () => {
    test("should render the story's nested blocks", async ({ page }) => {
      await page.goto("/vue/test");

      await expect(page.locator("[data-test=root]").locator("> [data-test=page]")).toHaveCount(1);
      await expect(page.locator("[data-test=grid]")).toBeVisible();
      await expect(page.locator("[data-test=feature]")).toHaveCount(2);
      await expect(page.locator("[data-test=teaser]")).toContainText("hello");
    });

    test("should mark blocks as editable from their _editable data", async ({ page }) => {
      await page.goto("/vue/test");

      const teaser = page.locator("[data-test=teaser]");
      await expect(teaser).toHaveAttribute("data-blok-c", /"name":"teaser"/);
      await expect(teaser).toHaveAttribute("data-blok-uid", /\S+/);
      await expect(teaser).toHaveClass(/storyblok__outline/);
    });
  });

  test.describe("Bridge", () => {
    const editorQuery = (storyId: number) =>
      `?_storyblok=${storyId}&_storyblok_c=1&_storyblok_tk[space_id]=12345&_storyblok_tk[timestamp]=1677494658`;

    // The Preview Bridge only initializes inside an iframe, as the Visual
    // Editor hosts it, and injects a stylesheet when it does.
    const openInIframe = async (page: Page, baseURL: string | undefined, path: string) => {
      await page.setContent(`<iframe src="${baseURL}${path}"></iframe>`);
      const preview = page.frameLocator("iframe");
      await expect(preview.locator("[data-test=teaser]")).toBeVisible();
      return preview;
    };

    // The bridge only loads for the story the Visual Editor is editing, so the
    // URL needs the real story ID. Every block's `_editable` data carries it.
    const readStoryId = async (page: Page) => {
      await page.goto("/vue/test");
      const blockData = await page.locator("[data-test=teaser]").getAttribute("data-blok-c");
      const storyId = Number(JSON.parse(blockData ?? "{}").id);
      expect(storyId).toBeGreaterThan(0);
      return storyId;
    };

    test("should load the bridge inside the Visual Editor", async ({ page, baseURL }) => {
      const storyId = await readStoryId(page);

      const preview = await openInIframe(page, baseURL, `/vue/test${editorQuery(storyId)}`);

      await expect(preview.locator("#storyblok-bridge-stylesheet")).toBeAttached();
    });

    test("should not load the bridge when the Visual Editor edits another story", async ({
      page,
      baseURL,
    }) => {
      const storyId = await readStoryId(page);

      const preview = await openInIframe(page, baseURL, `/vue/test${editorQuery(storyId + 1)}`);
      await page.waitForLoadState("networkidle");

      await expect(preview.locator("#storyblok-bridge-stylesheet")).not.toBeAttached();
    });

    test("should not load the bridge outside the Visual Editor", async ({ page, baseURL }) => {
      const preview = await openInIframe(page, baseURL, "/vue/test");
      await page.waitForLoadState("networkidle");

      await expect(preview.locator("#storyblok-bridge-stylesheet")).not.toBeAttached();
    });
  });

  test.describe("StoryblokRichText", () => {
    test("should render headings, emoji and links", async ({ page }) => {
      await page.goto("/vue/test-richtext");

      for (const level of [1, 2, 3, 4, 5, 6]) {
        await expect(page.locator(`h${level}`).first()).toContainText(`Headline ${level}`);
      }
      await expect(page.locator("span[data-emoji]").first()).toBeVisible();
      await expect(page.locator('a[href*="storyblok.com"]').first()).toBeVisible();
    });

    test("should keep internal story links in the same tab", async ({ page }) => {
      await page.goto("/vue/test-richtext");

      await expect(page.getByRole("link", { name: "Internal Link" })).toHaveAttribute(
        "target",
        "_self",
      );
    });

    test("should render embedded blocks through StoryblokBlock", async ({ page }) => {
      await page.goto("/vue/test-richtext");

      await expect(page.locator("[data-test=emoji-randomizer]").first()).toBeVisible();
    });
  });
});
