import { describe, expect, it } from "vitest";

import { buildNames, renderSeparateFiles } from "./render";

describe("buildNames", () => {
  it("should give colliding component names distinct definition types", () => {
    const names = buildNames(["teaser-list", "teaser_list"], {});

    const definitions = [...names.definitionByComponent.values()];
    expect(new Set(definitions).size).toBe(2);
    expect(definitions[0]).toBe("TeaserListBlockDefinition");
  });

  it("should emit a valid identifier for a name starting with a digit", () => {
    const names = buildNames(["2_col"], {});

    expect(names.definitionByComponent.get("2_col")).toMatch(/^[A-Za-z_$][\w$]*$/);
  });

  it("should decorate every surface name with the prefix and suffix", () => {
    const names = buildNames(["hero"], { typePrefix: "Sb", typeSuffix: "Type" });

    expect(names).toMatchObject({
      blocks: "SbBlocksType",
      schema: "SbSchemaType",
      block: "SbBlockType",
      story: "SbStoryType",
      storyMapi: "SbStoryMapiType",
    });
    expect(names.definitionByComponent.get("hero")).toBe("SbHeroBlockDefinitionType");
  });
});

describe("renderSeparateFiles", () => {
  it("should give colliding component names distinct files and import them by .js specifier", () => {
    const outputs = renderSeparateFiles({
      blocks: ["teaser-list", "teaser_list"].map((componentName) => ({
        componentName,
        definitionBody: "{ name: 'x'; fields: [] }",
        customFieldTypes: [],
      })),
      fieldPlugins: { kind: "none", reason: "unused", searchedPath: "" },
      space: "1",
      filename: "storyblok-schema",
    });

    const blockFiles = [...outputs.keys()].filter((path) => path.startsWith("blocks/")).sort();
    expect(blockFiles).toHaveLength(2);
    const main = outputs.get("storyblok-schema.d.ts")!;
    for (const file of blockFiles) {
      expect(main).toContain(`'./${file.replace(/\.d\.ts$/, ".js")}'`);
    }
  });
});
