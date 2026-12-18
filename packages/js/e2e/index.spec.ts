import { expect, test } from "@playwright/test";
import type { FrameLocator, Page } from "@playwright/test";

// The demo space's `js` story, which the playground fetches.
const STORY_ID = 110300312;

const editorUrl = (storyId: number) =>
  `/?_storyblok=${storyId}&_storyblok_c=page&_storyblok_tk[space_id]=12345&_storyblok_tk[timestamp]=1677494658`;

// The Preview Bridge only initializes inside an iframe, as the Visual Editor
// hosts it, and injects a stylesheet when it does.
const openInIframe = async (
  page: Page,
  baseURL: string | undefined,
  path: string,
): Promise<FrameLocator> => {
  await page.setContent(`<iframe src="${baseURL}${path}"></iframe>`);
  return page.frameLocator("iframe");
};

const bridgeStylesheet = (preview: FrameLocator) => preview.locator("#storyblok-bridge-stylesheet");

const collectConsoleErrors = (page: Page): string[] => {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      errors.push(message.text());
    }
  });
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
};

test.describe("@storyblok/js", () => {
  test("should render rich text with custom renderers", async ({ page }) => {
    const errors = collectConsoleErrors(page);
    await page.goto("/");
    await page.locator(".render-rich-text").click();

    const html = await page.locator("#rich-text-container").innerHTML();

    expect(html).toBe(
      '<p></p><p>Hola<strong>in bold</strong></p><p><button href="jane@example.com">jane@example.com</button></p><span data-blok="{&quot;component&quot;:&quot;custom_component&quot;,&quot;message&quot;:&quot;hey John&quot;}" style="display: none"></span><p></p><p>paragraph after empty line</p><p></p><ul><li><p>an item in a list</p></li><li><p>another item</p></li></ul><p></p><ol><li><p>item in another list</p></li><li><p>another item</p></li></ol><p></p><blockquote><p>this is a quote</p></blockquote><p></p><hr><p></p><p>some words after an &lt;hr&gt;</p><p></p><p><em>italic text</em></p><p></p><p><s>strikethrough</s></p><p></p><p><u>underlined</u></p><p></p><p><sup>superscript</sup></p><p></p><p><sub>subscript</sub></p><p></p><p><code>inline code</code> </p>',
    );
    expect(errors).toEqual([]);
  });

  test.describe("Bridge", () => {
    test("should start the bridge for the story being edited", async ({ page, baseURL }) => {
      const preview = await openInIframe(page, baseURL, editorUrl(STORY_ID));
      await preview.locator(".with-bridge").click();
      await expect(bridgeStylesheet(preview)).toBeAttached();
    });

    test("should not start the bridge when another story is edited", async ({ page, baseURL }) => {
      const preview = await openInIframe(page, baseURL, editorUrl(STORY_ID + 1));
      await preview.locator(".with-bridge").click();
      // The story ID check has run, and the bridge chunk has loaded, so any
      // start callback it queued would have run.
      await expect(preview.locator("body[data-bridge-checked]")).toBeAttached();
      await expect
        .poll(() => preview.locator("body").evaluate(() => typeof window.StoryblokBridge))
        .toBe("function");
      await expect(bridgeStylesheet(preview)).not.toBeAttached();
    });

    test("should not load the bridge with bridge: false", async ({ page, baseURL }) => {
      const errors = collectConsoleErrors(page);
      const preview = await openInIframe(page, baseURL, editorUrl(STORY_ID));
      await preview.locator(".without-bridge").click();
      await expect(preview.locator("body[data-bridge-checked]")).toBeAttached();
      // Loading the bridge sets this global synchronously.
      expect(
        await preview.locator("body").evaluate(() => typeof window.storyblokRegisterEvent),
      ).toBe("undefined");
      await expect(bridgeStylesheet(preview)).not.toBeAttached();
      expect(errors).toEqual([]);
    });

    test("should set the bridge's window globals with loadStoryblokBridge", async ({ page }) => {
      const errors = collectConsoleErrors(page);
      await page.goto("/");
      await page.locator(".load-bridge").click();
      await page.waitForFunction(
        () =>
          typeof window.storyblokRegisterEvent === "function" &&
          typeof window.StoryblokBridge === "function",
      );
      expect(errors).toEqual([]);
    });
  });
});
