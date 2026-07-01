import { describe, expect, it } from "vitest";

import { classifyExports, loadSchema } from "./load-schema";

describe("loadSchema", () => {
  it("should throw a clear error when the entry file does not exist", async () => {
    await expect(loadSchema("/definitely/missing/schema.ts")).rejects.toThrow(
      /Schema entry file not found/,
    );
  });
});

// The DSL export predicates (`isComponent` / `isDatasource` / `isSchemaObject`)
// are unit-tested in `src/utils/schema/classify-exports.test.ts`. This suite
// covers the push-specific wire mapping in `classifyExports`.

describe("classifyExports", () => {
  it("should classify a mixed module and map blocks to the wire schema shape", () => {
    const moduleExports = {
      pageBlock: {
        name: "page",
        id: 1,
        created_at: "",
        updated_at: "",
        fields: [{ name: "title", type: "text", pos: 0 }],
      },
      heroBlock: {
        name: "hero",
        id: 1,
        created_at: "",
        updated_at: "",
        fields: [{ name: "headline", type: "text", pos: 0 }],
      },
      colorsDatasource: { name: "Colors", slug: "colors", id: 1, created_at: "", updated_at: "" },
      headlineField: { type: "text", max_length: 120 },
      someHelper: () => {},
      StoryblokTypes: undefined,
    };

    const result = classifyExports(moduleExports);

    expect(result.components).toHaveLength(2);
    expect(result.components[0].name).toBe("page");
    expect(result.components[0].schema).toEqual({ title: { type: "text", pos: 0 } });
    expect(result.components[1].name).toBe("hero");
    expect(result.datasources).toHaveLength(1);
    expect(result.datasources[0].name).toBe("Colors");
  });

  it("should map DSL reference keys (allow, datasource) to their wire equivalents", () => {
    const moduleExports = {
      pageBlock: {
        name: "page",
        fields: [
          { name: "body", type: "bloks", pos: 0, allow: ["hero", "teaser"] },
          { name: "theme", type: "option", pos: 1, source: "internal", datasource: "colors" },
        ],
      },
    };

    const { components } = classifyExports(moduleExports);

    expect(components[0].schema).toEqual({
      body: {
        type: "bloks",
        pos: 0,
        component_whitelist: ["hero", "teaser"],
        restrict_components: true,
        restrict_type: "",
      },
      theme: { type: "option", pos: 1, source: "internal", datasource_slug: "colors" },
    });
  });

  it("should return empty arrays when no matching exports", () => {
    const result = classifyExports({ helper: () => {}, constant: 42 });

    expect(result.components).toHaveLength(0);
    expect(result.datasources).toHaveLength(0);
  });

  it("should unwrap a schema object with blocks and datasources", () => {
    const moduleExports = {
      schema: {
        blocks: {
          pageBlock: {
            name: "page",
            id: 1,
            created_at: "",
            updated_at: "",
            fields: [{ name: "title", type: "text", pos: 0 }],
          },
          heroBlock: { name: "hero", id: 1, created_at: "", updated_at: "", fields: [] },
        },
        datasources: {
          colorsDatasource: {
            name: "Colors",
            slug: "colors",
            id: 1,
            created_at: "",
            updated_at: "",
          },
        },
      },
    };

    const result = classifyExports(moduleExports);

    expect(result.components).toHaveLength(2);
    expect(result.components[0].name).toBe("page");
    expect(result.components[1].name).toBe("hero");
    expect(result.datasources).toHaveLength(1);
    expect(result.datasources[0].name).toBe("Colors");
  });

  it("should unwrap a schema object that only has blocks (components-only space)", () => {
    const moduleExports = {
      schema: {
        blocks: {
          pageBlock: {
            name: "page",
            id: 1,
            created_at: "",
            updated_at: "",
            fields: [{ name: "title", type: "text", pos: 0 }],
          },
          heroBlock: { name: "hero", id: 1, created_at: "", updated_at: "", fields: [] },
        },
      },
    };

    const result = classifyExports(moduleExports);

    expect(result.components).toHaveLength(2);
    expect(result.components[0].name).toBe("page");
    expect(result.components[1].name).toBe("hero");
    expect(result.datasources).toHaveLength(0);
  });
});

// Regression: `collectSchemaExports` dedups by object identity, so two distinct
// definitions sharing a name both reach the push. The diff then emits two
// `create` actions for one name, both resolving to the first definition — a
// silent drop plus a race. The collision must be fatal before any API call.
describe("classifyExports duplicate identities", () => {
  it("should throw on two different blocks with the same name", () => {
    expect(() =>
      classifyExports({
        a: { name: "hero", fields: [{ name: "headline", type: "text" }] },
        b: { name: "hero", fields: [{ name: "subline", type: "text" }] },
      }),
    ).toThrow('Duplicate schema definitions: block name "hero"');
  });

  it("should throw on two different datasources with the same slug", () => {
    expect(() =>
      classifyExports({
        a: { name: "Colors", slug: "colors" },
        b: { name: "Brand Colors", slug: "colors" },
      }),
    ).toThrow('Duplicate schema definitions: datasource slug "colors"');
  });

  it("should report every colliding identity in one error", () => {
    expect(() =>
      classifyExports({
        a: { name: "hero", fields: [] },
        b: { name: "hero", fields: [{ name: "headline", type: "text" }] },
        c: { name: "page", fields: [] },
        d: { name: "page", fields: [{ name: "title", type: "text" }] },
      }),
    ).toThrow('Duplicate schema definitions: block name "hero", block name "page"');
  });

  it("should not throw when the same definition is exported directly and via the schema object", () => {
    const hero = { name: "hero", fields: [{ name: "headline", type: "text" }] };
    const colors = { name: "Colors", slug: "colors" };

    const result = classifyExports({
      hero,
      colors,
      schema: { blocks: { hero }, datasources: { colors } },
    });

    expect(result.components).toHaveLength(1);
    expect(result.datasources).toHaveLength(1);
  });
});

// Regression: a field with no `name` never reaches the wire at all, and one with
// no `type` reaches it as an empty object the Management API discards. Both push
// green and leave the field missing from the component, so the load has to
// refuse them.
describe("classifyExports unpushable fields", () => {
  it("should throw on a field with no name", () => {
    expect(() => classifyExports({ hero: { name: "hero", fields: [{ type: "text" }] } })).toThrow(
      'the field at index 0 in block "hero" has no "name"',
    );
  });

  it("should throw on a field with no type", () => {
    expect(() =>
      classifyExports({ hero: { name: "hero", fields: [{ name: "headline" }] } }),
    ).toThrow('field "headline" in block "hero" has no "type"');
  });

  it("should throw on a blank type", () => {
    expect(() =>
      classifyExports({ hero: { name: "hero", fields: [{ name: "headline", type: "  " }] } }),
    ).toThrow('field "headline" in block "hero" has no "type"');
  });

  it("should throw on a field entry that is not an object", () => {
    expect(() => classifyExports({ hero: { name: "hero", fields: ["headline"] } })).toThrow(
      'the entry at index 0 in block "hero" is not an object',
    );
  });

  it("should report every unpushable field in one error", () => {
    expect(() =>
      classifyExports({
        hero: { name: "hero", fields: [{ name: "headline" }, { type: "text" }] },
      }),
    ).toThrow(
      'field "headline" in block "hero" has no "type", the field at index 1 in block "hero" has no "name"',
    );
  });

  it("should point at schema validate for the full report", () => {
    expect(() =>
      classifyExports({ hero: { name: "hero", fields: [{ name: "headline" }] } }),
    ).toThrow("storyblok schema validate");
  });
});

// Regression: a non-array `dimensions` reads as no dimensions and deletes every
// remote one; a dimension without a `name` or `entry_value` is dropped from the
// update and pushes green; a blank one fails mid-push, after other entities were
// written.
describe("classifyExports unpushable dimensions", () => {
  const withDimensions = (dimensions: unknown) => ({
    themes: { name: "Themes", slug: "themes", dimensions },
  });

  it("should throw on dimensions that are not an array", () => {
    expect(() => classifyExports(withDimensions({ name: "Dark", entry_value: "dark" }))).toThrow(
      '"dimensions" in datasource "themes" is not an array',
    );
  });

  it("should throw on a dimension that is not an object", () => {
    expect(() => classifyExports(withDimensions([null]))).toThrow(
      'the dimension at index 0 in datasource "themes" is not an object.',
    );
  });

  it("should throw on a dimension with no entry_value", () => {
    expect(() =>
      classifyExports(withDimensions([{ name: "Dark", entry_value: "dark" }, { name: "Light" }])),
    ).toThrow(
      'the dimension at index 1 in datasource "themes" has a missing or blank "entry_value"',
    );
  });

  it("should throw on a blank name or entry_value", () => {
    expect(() => classifyExports(withDimensions([{ name: "  ", entry_value: "" }]))).toThrow(
      'the dimension at index 0 in datasource "themes" has a missing or blank "name", the dimension at index 0 in datasource "themes" has a missing or blank "entry_value"',
    );
  });

  // `schema push` decides against the remote state whether duplicates may be sent.
  it("should accept dimensions sharing a value", () => {
    const result = classifyExports(
      withDimensions([
        { name: "Light", entry_value: "light" },
        { name: "Day", entry_value: "light" },
      ]),
    );
    expect(result.datasources).toHaveLength(1);
  });
});

describe("classifyExports folders", () => {
  const folder = (name: string, parent?: any) => ({
    name,
    ...(parent && { parent }),
    path: parent ? `${parent.path}/${name}` : name,
  });

  it("should collect registered folders from a schema object", () => {
    const layout = folder("Layout");
    const heros = folder("Heros", layout);
    const data = classifyExports({ schema: { blocks: {}, folders: { layout, heros } } });
    expect(data.folders).toEqual([
      { name: "Layout", path: "layout", parentPath: null },
      { name: "Heros", path: "layout/heros", parentPath: "layout" },
    ]);
  });

  it("should materialize folders from block folder paths, including prefixes", () => {
    const data = classifyExports({
      hero: { name: "hero", folder: "Layout/Heros", fields: [] },
    });
    expect(data.folders.map((f) => f.path)).toEqual(["layout", "layout/heros"]);
  });

  it("should materialize folders from allow entries", () => {
    const data = classifyExports({
      page: {
        name: "page",
        fields: [{ name: "body", type: "bloks", allow: [{ folder: "Marketing" }] }],
      },
    });
    expect(data.folders).toEqual([{ name: "Marketing", path: "marketing", parentPath: null }]);
  });

  it("should materialize folders from deny entries", () => {
    // Without this the folder never reaches `local.folders`, so push resolves the
    // group denylist against nothing and writes a slug path where a uuid belongs.
    const data = classifyExports({
      page: {
        name: "page",
        fields: [{ name: "body", type: "bloks", deny: [{ folder: "Legacy" }] }],
      },
    });
    expect(data.folders).toEqual([{ name: "Legacy", path: "legacy", parentPath: null }]);
  });

  it("should not materialize folders from a deny the wire mapping drops", () => {
    // A `text` field has no denylist, so `mapFieldToWire` drops the `deny`.
    // Harvesting the folder anyway would create a component group that nothing
    // goes on to reference.
    const data = classifyExports({
      page: {
        name: "page",
        fields: [{ name: "title", type: "text", deny: [{ folder: "Legacy" }] }],
      },
    });
    expect(data.folders).toEqual([]);
  });

  it("should materialize folders from both restriction lists on one field", () => {
    const data = classifyExports({
      page: {
        name: "page",
        fields: [
          { name: "body", type: "bloks", allow: [{ folder: "Marketing" }] },
          { name: "aside", type: "bloks", deny: [{ folder: "Legacy/Archive" }] },
        ],
      },
    });
    // Order comes from `buildLocalFolders` (parents before children), so assert
    // membership rather than coupling this to its sort.
    expect(data.folders.map((f) => f.path).sort()).toEqual([
      "legacy",
      "legacy/archive",
      "marketing",
    ]);
  });

  it("should dedupe by slug path with registered display name winning", () => {
    const data = classifyExports({
      myLayout: folder("My Layout"),
      hero: { name: "hero", folder: "my layout/Heros", fields: [] },
    });
    const root = data.folders.find((f) => f.path === "my-layout");
    expect(root?.name).toBe("My Layout");
  });

  it("should throw on conflicting registered names for the same slug path", () => {
    expect(() =>
      classifyExports({
        a: folder("My Layout"),
        b: folder("My-Layout"),
      }),
    ).toThrow('Conflicting folder names for path "my-layout": "My Layout" vs "My-Layout"');
  });

  it("should throw on duplicate slugified leaf names under different parents", () => {
    expect(() =>
      classifyExports({
        a: { name: "hero", folder: "Layout/Heros", fields: [] },
        b: { name: "card", folder: "Marketing/Heros", fields: [] },
      }),
    ).toThrow(
      /Duplicate folder name "heros" \(folders "layout\/heros" and "marketing\/heros"\): Storyblok group names must be unique per space/,
    );
  });

  it("should not throw when the same leaf appears via dedupe of a single path", () => {
    expect(() =>
      classifyExports({
        a: { name: "hero", folder: "Layout/Heros", fields: [] },
        b: { name: "card", folder: "layout/heros", fields: [] },
      }),
    ).not.toThrow();
  });

  it("should not classify folders as components or datasources", () => {
    const data = classifyExports({ layout: folder("Layout") });
    expect(data.components).toEqual([]);
    expect(data.datasources).toEqual([]);
  });

  it("should unwrap a schema object that only has folders", () => {
    const data = classifyExports({
      schema: {
        folders: {
          layout: { name: "Layout", path: "Layout" },
        },
      },
    });
    expect(data.folders).toEqual([{ name: "Layout", path: "layout", parentPath: null }]);
  });
});
