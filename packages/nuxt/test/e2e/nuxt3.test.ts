import { fileURLToPath } from "node:url";
import { $fetch, setup } from "@nuxt/test-utils/e2e";
import { describe, expect, it } from "vitest";

/** The module in a Nuxt 3 app, with Nuxt 3's directory layout and static content. */
describe("@storyblok/nuxt in Nuxt 3", async () => {
  await setup({
    rootDir: fileURLToPath(new URL("../fixtures/nuxt3", import.meta.url)),
    dev: true,
  });

  it("should run on Nuxt 3", async () => {
    const html = await $fetch<string>("/");
    expect(html).toMatch(/data-test="nuxt-version"[^>]*>3\./);
  });

  it("should render blocks from componentsDir, including subdirectories", async () => {
    const html = await $fetch<string>("/");
    expect(html).toContain('data-test="page"');
    expect(html).toMatch(/data-test="teaser"[^>]*>Hello from Nuxt 3</);
  });

  it("should not render a client-only block during SSR", async () => {
    const html = await $fetch<string>("/");
    expect(html).not.toContain('data-test="viewport-width"');
  });
});
