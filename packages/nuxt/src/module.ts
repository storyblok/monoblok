import {
  addComponent,
  addComponentsDir,
  addImports,
  addPluginTemplate,
  defineNuxtModule,
  resolveAlias,
  useLogger,
} from "@nuxt/kit";
import type { NuxtHookName } from "@nuxt/schema";
import { generatePlugin, selectBlockComponents } from "./plugin-template";
import { removedOptionsWarning } from "./removed-options";
import type { ModuleOptions } from "./types";

export * from "./types";

/** Composables and helpers auto-imported from `@storyblok/vue`. */
const AUTO_IMPORTS = [
  "useStoryblokState",
  "useStoryblokEditorEvent",
  "createRichTextRenderer",
  "provideStoryblokBlocks",
  "storyblokEditable",
  "editableField",
  "isInEditor",
];

/** Types auto-imported from `@storyblok/vue`. */
const AUTO_IMPORT_TYPES = [
  "StoryblokBlockData",
  "StoryblokBlockComponentProps",
  "StoryblokEditableProps",
  "StoryblokVueRichTextComponentMap",
  "StoryblokVueRichTextProps",
  "StoryblokRichTextDoc",
  "StoryblokRichTextInput",
  "LivePreviewStory",
];

export default defineNuxtModule<ModuleOptions>({
  meta: {
    name: "@storyblok/nuxt",
    configKey: "storyblok",
    // The lowest version CI tests, in the Nuxt 3 fixture.
    compatibility: { nuxt: ">=3.21.0" },
  },
  defaults: {
    componentsDir: "~/storyblok",
    devtools: false,
  },
  setup(options, nuxt) {
    const warning = removedOptionsWarning(options);
    if (warning) useLogger("@storyblok/nuxt").warn(warning);

    if (nuxt.options.vite.optimizeDeps) {
      nuxt.options.vite.optimizeDeps.include = nuxt.options.vite.optimizeDeps.include || [];
      nuxt.options.vite.optimizeDeps.include.push("@storyblok/vue");

      nuxt.options.vite.optimizeDeps.exclude = nuxt.options.vite.optimizeDeps.exclude || [];
      nuxt.options.vite.optimizeDeps.exclude.push("fsevents");
    }
    nuxt.options.build.transpile.push("@storyblok/vue");
    // The generated `components.d.ts` imports the bare "@storyblok/vue". Apps depend only on
    // `@storyblok/nuxt`, so under pnpm's strict layout TypeScript can't resolve it, and
    // `StoryblokBlock` and `StoryblokRichText` silently become `any`. Hoisting adds a path alias.
    nuxt.options.typescript.hoist.push("@storyblok/vue");

    for (const name of ["StoryblokBlock", "StoryblokRichText"]) {
      addComponent({ name, export: name, filePath: "@storyblok/vue" });
    }
    addImports(AUTO_IMPORTS.map((name) => ({ name, from: "@storyblok/vue" })));
    addImports(AUTO_IMPORT_TYPES.map((name) => ({ name, from: "@storyblok/vue", type: true })));

    const { componentsDir, fallbackComponent, warnings } = options;
    if (componentsDir) {
      addComponentsDir({ path: componentsDir, pathPrefix: false });
    } else if (fallbackComponent || warnings !== undefined) {
      useLogger("@storyblok/nuxt").warn(
        "`fallbackComponent` and `warnings` are ignored because `componentsDir` is `false`. " +
          "Pass `fallback` and `warnings` to `createStoryblok()` in your own plugin instead.",
      );
    }

    addPluginTemplate({
      filename: "storyblok-plugin.mjs",
      getContents: ({ app }) => {
        if (!componentsDir) return generatePlugin();

        const blocks = selectBlockComponents(
          app.components,
          resolveAlias(componentsDir, nuxt.options.alias),
        );
        if (fallbackComponent && !blocks.some((c) => c.pascalName === fallbackComponent)) {
          throw new Error(
            `[@storyblok/nuxt] \`fallbackComponent\` "${fallbackComponent}" is not a component in ${componentsDir}.`,
          );
        }
        return generatePlugin(blocks, fallbackComponent, warnings);
      },
    });

    if (options.devtools) {
      nuxt.hook("devtools:customTabs" as NuxtHookName, (iframeTabs: Array<unknown>): void => {
        iframeTabs.push({
          name: "storyblok",
          title: "Storyblok",
          icon: "i-logos-storyblok-icon",
          view: {
            type: "iframe",
            src: "https://app.storyblok.com/#!/me/spaces/",
          },
        });
      });
    }
  },
});
