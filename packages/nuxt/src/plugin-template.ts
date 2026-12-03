import type { Component } from "nuxt/schema";
import { normalize } from "pathe";

/**
 * Generates the plugin that installs `createStoryblok` with the block
 * components, which also registers `v-editable`. Without components it only
 * registers `v-editable`. Each component is wrapped
 * in `defineAsyncComponent` so it loads only when a block of its type renders.
 * Client-only components (`.client.vue`) are also wrapped in `createClientOnly`,
 * as Nuxt does, so they render nothing during SSR.
 */
export function generatePlugin(
  components?: Pick<Component, "pascalName" | "filePath" | "mode">[],
  fallbackComponent?: string,
  warnings = true,
): string {
  const lines = [
    `import { defineAsyncComponent } from "vue";`,
    `import { createStoryblok, vEditable } from "@storyblok/vue";`,
    `import { defineNuxtPlugin } from "#app/nuxt";`,
    ``,
  ];

  if (components?.some((c) => c.mode === "client")) {
    lines.splice(3, 0, `import { createClientOnly } from "#app/components/client-only";`);
  }

  if (components) {
    lines.push(
      `const components = {`,
      ...components.map(
        ({ pascalName, filePath, mode }) =>
          `  ${JSON.stringify(pascalName)}: defineAsyncComponent(() => import(${JSON.stringify(filePath)})${mode === "client" ? ".then((c) => createClientOnly(c.default))" : ""}),`,
      ),
      `};`,
      ``,
    );
  }

  const fallback = fallbackComponent
    ? `components[${JSON.stringify(fallbackComponent)}]`
    : "undefined";
  lines.push(
    `export default defineNuxtPlugin({`,
    `  name: "storyblok",`,
    `  setup({ vueApp }) {`,
    components
      ? `    vueApp.use(createStoryblok({ components, fallback: ${fallback}${warnings ? "" : ", warnings: false"} }));`
      : `    vueApp.directive("editable", vEditable);`,
    `  },`,
    `});`,
    ``,
  );
  return lines.join("\n");
}

/** Components in `dir`, one per name, excluding server-only components. */
export function selectBlockComponents<
  T extends Pick<Component, "pascalName" | "filePath" | "mode">,
>(components: T[], dir: string): T[] {
  // `normalize` keeps a trailing slash, e.g. from `componentsDir: "~/storyblok/"`.
  const prefix = `${normalize(dir).replace(/\/+$/, "")}/`;
  const seen = new Set<string>();
  return components.filter((component) => {
    if (!normalize(component.filePath).startsWith(prefix) || component.mode === "server") {
      return false;
    }
    if (seen.has(component.pascalName)) return false;
    seen.add(component.pascalName);
    return true;
  });
}
