import { describe, expect, it } from "vitest";

import { generatePlugin, selectBlockComponents } from "./plugin-template";

const component = (
  pascalName: string,
  filePath: string,
  mode: "all" | "server" | "client" = "all",
) => ({
  pascalName,
  filePath,
  mode,
});

describe("selectBlockComponents", () => {
  it("should keep only components inside the directory", () => {
    const selected = selectBlockComponents(
      [
        component("Teaser", "/app/storyblok/sub/Teaser.vue"),
        component("NuxtLink", "/node_modules/nuxt/link.js"),
        component("Other", "/app/storyblok-other/Other.vue"),
      ],
      "/app/storyblok",
    );

    expect(selected.map((c) => c.pascalName)).toEqual(["Teaser"]);
  });

  it("should skip server-only components and duplicate names", () => {
    const selected = selectBlockComponents(
      [
        component("Teaser", "/app/storyblok/Teaser.vue"),
        component("Teaser", "/app/storyblok/Teaser.client.vue", "client"),
        component("Heavy", "/app/storyblok/Heavy.server.vue", "server"),
      ],
      "/app/storyblok",
    );

    expect(selected.map((c) => c.filePath)).toEqual(["/app/storyblok/Teaser.vue"]);
  });

  it("should ignore a trailing slash on the directory", () => {
    const selected = selectBlockComponents(
      [
        component("Teaser", "/app/storyblok/Teaser.vue"),
        component("Other", "/app/storyblok-other/Other.vue"),
      ],
      "/app/storyblok/",
    );

    expect(selected.map((c) => c.pascalName)).toEqual(["Teaser"]);
  });

  it("should match Windows paths", () => {
    const selected = selectBlockComponents(
      [component("Teaser", "C:\\app\\storyblok\\Teaser.vue")],
      "C:\\app\\storyblok",
    );

    expect(selected).toHaveLength(1);
  });
});

describe("generatePlugin", () => {
  it("should register every component lazily under its name", () => {
    const code = generatePlugin([component("Teaser", "/app/storyblok/Teaser.vue")]);

    expect(code).toContain(
      '"Teaser": defineAsyncComponent(() => import("/app/storyblok/Teaser.vue")),',
    );
    expect(code).toContain("vueApp.use(createStoryblok({ components, fallback: undefined }));");
    expect(code).not.toContain("vueApp.directive(");
  });

  it("should render client-only components only on the client", () => {
    const code = generatePlugin([
      component("Teaser", "/app/storyblok/Teaser.vue"),
      component("Map", "/app/storyblok/Map.client.vue", "client"),
    ]);

    expect(code).toContain('import { createClientOnly } from "#app/components/client-only";');
    expect(code).toContain(
      '"Map": defineAsyncComponent(() => import("/app/storyblok/Map.client.vue").then((c) => createClientOnly(c.default))),',
    );
    expect(code).toContain(
      '"Teaser": defineAsyncComponent(() => import("/app/storyblok/Teaser.vue")),',
    );
  });

  it("should not import createClientOnly without client-only components", () => {
    const code = generatePlugin([component("Teaser", "/app/storyblok/Teaser.vue")]);

    expect(code).not.toContain("createClientOnly");
  });

  it("should use the named component as fallback", () => {
    const code = generatePlugin(
      [component("FallbackBlock", "/app/storyblok/FallbackBlock.vue")],
      "FallbackBlock",
    );

    expect(code).toContain('fallback: components["FallbackBlock"]');
  });

  it("should pass warnings: false through", () => {
    const code = generatePlugin(
      [component("Teaser", "/app/storyblok/Teaser.vue")],
      undefined,
      false,
    );

    expect(code).toContain("createStoryblok({ components, fallback: undefined, warnings: false })");
  });

  it("should only register the directive without components", () => {
    const code = generatePlugin();

    expect(code).toContain('vueApp.directive("editable", vEditable);');
    expect(code).not.toContain("createStoryblok({");
  });
});
