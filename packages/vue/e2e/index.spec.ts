import { expect, test } from "@playwright/test";

// Runs against the integration-tests playground and the public demo space, so
// it covers `useStoryblok`, `StoryblokComponent` and `StoryblokRichText`
// through a real bundler, browser and API. Behaviour that needs neither lives
// in the unit tests under `src/`.
test.describe("@storyblok/vue", () => {
  test.describe("useStoryblok and StoryblokComponent", () => {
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
    test("should load the bridge inside the Visual Editor", async ({ page }) => {
      await page.goto(
        "/vue/test?_storyblok=1&_storyblok_c=1&_storyblok_tk[space_id]=12345&_storyblok_tk[timestamp]=1677494658",
      );
      await expect
        .poll(() =>
          page.evaluate(
            () => typeof (window as unknown as Record<string, unknown>).StoryblokBridge,
          ),
        )
        .toBe("function");
    });

    test("should not load the bridge outside the Visual Editor", async ({ page }) => {
      await page.goto("/vue/test");
      await expect(page.locator("[data-test=teaser]")).toBeVisible();
      expect(
        await page.evaluate(
          () => typeof (window as unknown as Record<string, unknown>).StoryblokBridge,
        ),
      ).toBe("undefined");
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

    test("should render embedded blocks through StoryblokComponent", async ({ page }) => {
      await page.goto("/vue/test-richtext");

      await expect(page.locator("[data-test=emoji-randomizer]").first()).toBeVisible();
    });
  });
});
