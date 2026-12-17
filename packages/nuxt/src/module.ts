import {
  addComponentsDir,
  addImports,
  addImportsDir,
  addPlugin,
  createResolver,
  defineNuxtModule,
  useLogger,
} from "@nuxt/kit";
import type { NuxtHookName } from "@nuxt/schema";
import type { Nuxt } from "nuxt/schema";
import { getDeprecationWarnings, toRuntimeConfig } from "./options";
import type { AllModuleOptions } from "./types";

export * from "./types";

export default defineNuxtModule<AllModuleOptions>({
  meta: {
    name: "@storyblok/nuxt",
    configKey: "storyblok",
  },
  defaults: {
    // The empty access tokens keep their runtime config keys, so environment
    // variables can override them.
    accessToken: "",
    clientOptions: { accessToken: "" },
    enableSudoMode: false,
    bridge: true,
    devtools: false,
    componentsDir: "~/storyblok",
    enableServerClient: false,
  },
  setup(options: AllModuleOptions, nuxt: Nuxt) {
    const resolver = createResolver(import.meta.url);

    const logger = useLogger("@storyblok/nuxt");
    for (const warning of getDeprecationWarnings(options)) {
      logger.warn(warning);
    }

    if (nuxt.options.vite.optimizeDeps) {
      nuxt.options.vite.optimizeDeps.include = nuxt.options.vite.optimizeDeps.include || [];
      nuxt.options.vite.optimizeDeps.include.push("@storyblok/vue");

      nuxt.options.vite.optimizeDeps.exclude = nuxt.options.vite.optimizeDeps.exclude || [];
      nuxt.options.vite.optimizeDeps.exclude.push("fsevents");
    }

    // Enable dirs
    if (options.componentsDir) {
      addComponentsDir({ path: options.componentsDir, global: true, pathPrefix: false });
    }
    nuxt.options.build.transpile.push(resolver.resolve("./runtime"));
    nuxt.options.build.transpile.push("@storyblok/nuxt");
    nuxt.options.build.transpile.push("@storyblok/vue");
    addImportsDir(resolver.resolve("./runtime/composables"));

    const runtimeConfig = toRuntimeConfig(options);
    if (runtimeConfig.server) {
      nuxt.options.runtimeConfig.storyblok = runtimeConfig.server;
    }
    nuxt.options.runtimeConfig.public.storyblok = runtimeConfig.public;

    // `usePlugin: false` is the deprecated name for `enableSudoMode: true`.
    if (!options.enableSudoMode && options.usePlugin !== false) {
      addPlugin(resolver.resolve("./runtime/plugin"));
    }

    nuxt.hook("nitro:config", (nitroConfig) => {
      nitroConfig.alias = nitroConfig.alias || {};
      nitroConfig.alias["#storyblok/server"] = resolver.resolve("./runtime/server");
    });
    nuxt.options.alias["#storyblok/server"] = resolver.resolve("./runtime/server");

    // Add auto imports
    // `useStoryblok` from `@storyblok/vue` is left out on purpose: it fetches
    // in `setup` without `useAsyncData`, so Nuxt would fetch the story again
    // while hydrating. `useAsyncStoryblok` is the Nuxt equivalent.
    const names = [
      "useStoryblokClient",
      "useStoryblokBridge",
      "editableField",
      "storyblokEditable",
      "renderRichText",
      "StoryblokRichText",
      "useStoryblokRichText",
    ];
    for (const name of names) {
      addImports({ name, as: name, from: "@storyblok/vue" });
    }
    const typeNames = [
      "StoryblokBlockData",
      "StoryblokStory",
      "StoryblokRichTextDoc",
      "StoryblokRichTextImageOptions",
      "StoryblokRichTextMark",
      "StoryblokRichTextNode",
      "StoryblokRichTextProps",
      "StoryblokRichTextRenderContext",
      "StoryblokVueRichTextComponentMap",
      "StoryblokVueRichTextProps",
      "StoryblokVueRichTextRenderContext",
    ];
    for (const name of typeNames) {
      addImports({ name, as: name, from: "@storyblok/vue", type: true });
    }
    if (!nuxt.options.imports.scan) {
      addImports({
        name: "useAsyncStoryblok",
        as: "useAsyncStoryblok",
        from: resolver.resolve("runtime/composables/useAsyncStoryblok"),
      });
    }

    nuxt.options.typescript.hoist.push("@storyblok/vue");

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
