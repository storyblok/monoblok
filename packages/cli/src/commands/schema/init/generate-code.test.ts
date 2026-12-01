import ts from "typescript";
import { describe, expect, it } from "vitest";

import { componentVarName, resolveVarNames } from "@storyblok/schema/internal/codegen";

import { mapFieldToWire } from "../map-to-wire";
import {
  componentFileName,
  datasourceVarName,
  generateComponentFile,
  generateDatasourceFile,
  generateFoldersFile,
  generateSchemaFile,
  resolveComponents,
  resolveDatasources,
  resolveFileNames,
  resolveFolders,
} from "./generate-code";

/** Compiles and runs a generated block file, returning the block it defines. */
function evaluateBlockFile(code: string): unknown {
  const { outputText, diagnostics } = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
    reportDiagnostics: true,
  });
  expect(diagnostics).toEqual([]);
  const exports: Record<string, unknown> = {};
  const schemaModule = {
    defineBlock: (block: unknown) => block,
    defineField: (name: string, field: object) => ({ name, ...field }),
  };
  new Function("require", "exports", outputText)(() => schemaModule, exports);
  return Object.values(exports)[0];
}

describe("generateComponentFile", () => {
  it("should omit component metadata that is already at its reset value", () => {
    // Push always sends these keys with their reset value, so a space that never
    // had them set comes back holding `""` rather than `null`. Emitting that back
    // would make a second `init` differ from the first for a field nobody set.
    const component = {
      id: 1,
      name: "page",
      display_name: "",
      description: "",
      color: "",
      icon: "",
      preview_field: "",
      internal_tag_ids: [],
      created_at: "",
      updated_at: "",
      schema: { title: { type: "text", pos: 0 } },
    };

    const result = generateComponentFile(component as any);

    expect(result).toContain("  name: 'page',");
    for (const key of ["display_name", "description", "color", "icon", "preview_field"]) {
      expect(result).not.toContain(`${key}:`);
    }
  });

  it("should keep component metadata that holds a real value", () => {
    const component = {
      id: 1,
      name: "page",
      display_name: "Page",
      color: "#fff",
      created_at: "",
      updated_at: "",
      schema: { title: { type: "text", pos: 0 } },
    };

    const result = generateComponentFile(component as any);

    expect(result).toContain("  display_name: 'Page',");
    expect(result).toContain("color: '#fff',");
  });

  it("should keep an empty options list on a custom field", () => {
    // A field plugin rejects a schema whose `options` is not a list.
    const component = {
      id: 1,
      name: "page",
      created_at: "",
      updated_at: "",
      schema: {
        color: { type: "custom", field_type: "acme-color", options: [], pos: 0 },
        theme: { type: "option", options: [], pos: 1 },
      },
    };

    const block = evaluateBlockFile(generateComponentFile(component as any));

    expect(block).toMatchObject({ fields: [{ name: "color", options: [] }, { name: "theme" }] });
    expect(block).not.toMatchObject({ fields: [{}, { options: expect.anything() }] });
  });

  it("should order fields the way the editor shows them when some have no pos", () => {
    const component = {
      id: 1,
      name: "page",
      created_at: "",
      updated_at: "",
      schema: {
        last: { type: "text", pos: 1 },
        unpositioned: { type: "text" },
        first: { type: "text", pos: 0 },
      },
    };

    const block = evaluateBlockFile(generateComponentFile(component as any));

    expect(block).toMatchObject({
      fields: [{ name: "unpositioned" }, { name: "first" }, { name: "last" }],
    });
  });

  it("should generate a defineBlock() file with a fields array", () => {
    const component = {
      id: 1,
      name: "page",
      display_name: "Page",
      created_at: "",
      updated_at: "",
      is_root: true,
      is_nestable: false,
      schema: {
        title: { type: "text", pos: 0, max_length: 70, required: true },
        body: { type: "bloks", pos: 1, component_whitelist: ["hero", "teaser"] },
      },
    };

    const result = generateComponentFile(component as any);

    expect(result).toContain("import {");
    expect(result).toContain("  defineBlock,");
    expect(result).toContain("  defineField,");
    expect(result).toContain("} from '@storyblok/schema';");
    expect(result).toContain("export const pageBlock = defineBlock({");
    expect(result).toContain("  name: 'page',");
    expect(result).toContain("  is_root: true,");
    expect(result).toContain("  is_nestable: false,");
    expect(result).toContain("fields: [");
    expect(result).toContain("defineField('title', {");
    expect(result).toContain("defineField('body', {");
    // The field config body and its closing brace align with `defineField` (4-space
    // call indent → 6-space body, 4-space closing brace).
    expect(result).toContain("    defineField('title', {\n      max_length: 70,");
    expect(result).toContain("\n    }),");
    expect(result).not.toMatch(/^\s+pos: \d/m);
    expect(result).not.toContain("id:");
    expect(result).not.toContain("created_at");
  });

  it("should escape backslashes and newlines in field values so the output round-trips", () => {
    const component = {
      id: 1,
      name: "vimeo-video",
      created_at: "",
      updated_at: "",
      description: "The identifier can be found here:\nhttps://vimeo.com/<id>",
      schema: {
        videoId: {
          type: "text",
          pos: 0,
          regex: String.raw`^\s*\b\w+(?:\s+\w+){0,3}\s*$`,
        },
      },
    };

    const result = generateComponentFile(component as any);

    // Backslashes are escaped so the regex survives byte-for-byte (was silently
    // corrupted to `^s*w+...` when only single quotes were escaped).
    expect(result).toContain(String.raw`regex: '^\\s*\\b\\w+(?:\\s+\\w+){0,3}\\s*$',`);
    // The multiline description is escaped instead of breaking the parse.
    expect(result).toContain(
      String.raw`description: 'The identifier can be found here:\nhttps://vimeo.com/<id>',`,
    );
    // No raw line break leaks into a string literal.
    expect(result).not.toContain("found here:\n");
  });

  it("should escape single quotes in field names", () => {
    const component = {
      id: 1,
      name: "page",
      created_at: "",
      updated_at: "",
      schema: {
        "it's": { type: "text", pos: 0 },
      },
    };

    const result = generateComponentFile(component as any);

    expect(result).toContain("defineField('it\\'s', {");
  });

  it("should reverse-map wire reference keys to the DSL form", () => {
    const component = {
      id: 1,
      name: "page",
      created_at: "",
      updated_at: "",
      schema: {
        body: { type: "bloks", pos: 0, component_whitelist: ["hero"] },
        theme: { type: "option", pos: 1, source: "internal", datasource_slug: "colors" },
      },
    };

    const result = generateComponentFile(component as any);

    expect(result).toContain("allow: [");
    expect(result).toContain("datasource: 'colors',");
    expect(result).toContain("source: 'internal',");
    expect(result).not.toContain("component_whitelist");
    expect(result).not.toContain("datasource_slug");
  });

  it("should drop restrict_components and restrict_type when they accompany a component_whitelist", () => {
    const component = {
      id: 1,
      name: "page",
      created_at: "",
      updated_at: "",
      schema: {
        body: {
          type: "bloks",
          pos: 0,
          component_whitelist: ["hero"],
          restrict_components: true,
          restrict_type: "",
        },
      },
    };

    const result = generateComponentFile(component as any);

    expect(result).toContain("allow: [");
    expect(result).not.toContain("restrict_components");
    expect(result).not.toContain("restrict_type");
  });

  it("should keep restrict_components and restrict_type for an unresolvable group restriction", () => {
    const component = {
      id: 1,
      name: "page",
      created_at: "",
      updated_at: "",
      schema: {
        body: {
          type: "bloks",
          pos: 0,
          restrict_components: true,
          restrict_type: "groups",
          component_group_whitelist: ["group-uuid"],
        },
      },
    };

    const result = generateComponentFile(component as any);

    expect(result).toContain("restrict_components: true,");
    expect(result).toContain("restrict_type: 'groups',");
  });

  // Regression: `restrict_type` was dropped for tag restrictions too, so the
  // round-trip pushed back a field whose tag lists the editor never reads. The
  // tag dimension has no `allow`/`deny` equivalent, so nothing re-derives it.
  it("should keep the tag lists and their flags for a tag restriction", () => {
    const component = {
      id: 1,
      name: "page",
      created_at: "",
      updated_at: "",
      schema: {
        body: {
          type: "bloks",
          pos: 0,
          restrict_components: true,
          restrict_type: "tags",
          component_tag_whitelist: [1, 2],
          component_tag_denylist: [3],
        },
      },
    };

    const result = generateComponentFile(component as any);

    expect(result).toContain("restrict_components: true,");
    expect(result).toContain("restrict_type: 'tags',");
    expect(result).toContain("component_tag_whitelist: [");
    expect(result).toContain("component_tag_denylist: [");
    expect(result).not.toContain("allow: [");
  });

  // Switching dimensions in the editor leaves the old lists behind. Emitting them
  // as `allow` would make the next push re-derive `restrict_type: ''` and restrict
  // the field by block name instead.
  it("should drop a stale name list rather than emit allow when the tag dimension is in force", () => {
    const component = {
      id: 1,
      name: "page",
      created_at: "",
      updated_at: "",
      schema: {
        body: {
          type: "bloks",
          pos: 0,
          restrict_components: true,
          restrict_type: "tags",
          component_tag_whitelist: [1],
          component_whitelist: ["hero"],
        },
      },
    };

    const result = generateComponentFile(component as any);

    expect(result).toContain("restrict_type: 'tags',");
    expect(result).not.toContain("allow: [");
    expect(result).not.toContain("component_whitelist");
  });

  // Regression, reproduced against a real space: requiring a non-empty tag list to
  // recognise the dimension dropped `restrict_type` and `restrict_components` for a
  // tag restriction whose lists happen to be empty, and nothing re-derives them —
  // `schema init` emitted a bare `defineField('content', { type: 'bloks' })` and the
  // next push unrestricted the field.
  it("should keep the tag dimension when its lists are empty", () => {
    const component = {
      id: 1,
      name: "page",
      created_at: "",
      updated_at: "",
      schema: {
        body: {
          type: "bloks",
          pos: 0,
          restrict_components: true,
          restrict_type: "tags",
          component_tag_whitelist: [],
          component_tag_denylist: [],
        },
      },
    };

    const result = generateComponentFile(component as any);

    expect(result).toContain("restrict_type: 'tags',");
    expect(result).toContain("restrict_components: true,");
    expect(result).not.toContain("allow: [");
  });

  // Regression: an empty tag list fell through to the name check, which treated a
  // `component_whitelist` the Management API had already made stale (by clearing it on
  // dimension switch) as live, emitting `allow` and dropping `restrict_type` on push.
  it("should drop a stale name list on bloks when the tag dimension selects nothing", () => {
    const component = {
      id: 1,
      name: "page",
      created_at: "",
      updated_at: "",
      schema: {
        body: {
          type: "bloks",
          pos: 0,
          restrict_components: true,
          restrict_type: "tags",
          component_tag_whitelist: [],
          component_whitelist: ["stale-name"],
        },
      },
    };

    const result = generateComponentFile(component as any);

    expect(result).toContain("restrict_type: 'tags',");
    expect(result).toContain("restrict_components: true,");
    expect(result).not.toContain("allow: [");
    expect(result).not.toContain("component_whitelist");
  });

  // The editor clears all six lists when you switch dimension, and the Management
  // API only strips stale name lists on `bloks` fields, so a `richtext` can carry
  // `restrict_type: 'tags'` next to a live name list. With no tag selected the tag
  // dimension restricts nothing, so claiming the field for it would drop the only
  // list actually in force.
  it("should keep a name list on a richtext whose tag dimension selects nothing", () => {
    const component = {
      id: 1,
      name: "page",
      created_at: "",
      updated_at: "",
      schema: {
        body: {
          type: "richtext",
          pos: 0,
          restrict_components: true,
          restrict_type: "tags",
          component_tag_whitelist: [],
          component_whitelist: ["hero"],
        },
      },
    };

    const result = generateComponentFile(component as any);

    expect(result).toContain("allow: [");
    expect(result).toContain("'hero'");
    expect(result).not.toContain("component_whitelist");
  });

  it("should not treat tag lists as a restriction when restrict_type does not select them", () => {
    const component = {
      id: 1,
      name: "page",
      created_at: "",
      updated_at: "",
      schema: {
        body: {
          type: "bloks",
          pos: 0,
          restrict_components: true,
          restrict_type: "",
          component_tag_whitelist: [1],
        },
      },
    };

    const result = generateComponentFile(component as any);

    // The tag list passes through verbatim but nothing puts it in force, so it is
    // not treated as the tag dimension. `restrict_components: true` is still real
    // state with nothing to re-derive it, so it round-trips with its selector.
    expect(result).toContain("component_tag_whitelist: [");
    expect(result).toContain("restrict_components: true,");
    expect(result).toContain("restrict_type: '',");
    expect(result).not.toContain("allow: [");
  });

  it("should resolve a group whitelist to allow: [folderVar] and import the folder when uuids are known", () => {
    const component = {
      id: 1,
      name: "landing",
      created_at: "",
      updated_at: "",
      schema: {
        body: {
          type: "bloks",
          pos: 0,
          restrict_components: true,
          restrict_type: "groups",
          component_group_whitelist: ["uuid-heros"],
        },
      },
    };

    const result = generateComponentFile(
      component as any,
      undefined,
      undefined,
      new Map([["uuid-heros", "herosFolder"]]),
    );

    expect(result).toContain("import { herosFolder } from '../folders';");
    expect(result).toContain("allow: [");
    expect(result).toContain("herosFolder,");
    expect(result).not.toContain("herosFolder'");
    expect(result).not.toContain("component_group_whitelist");
    expect(result).not.toContain("restrict_type");
    expect(result).not.toContain("restrict_components");
  });

  it("should resolve a group whitelist to allow refs even when an empty component_whitelist accompanies it", () => {
    // A field restricted to a group carries an empty `component_whitelist: []`
    // alongside the `component_group_whitelist` on the wire; the group refs must
    // win rather than the empty name whitelist producing `allow: []`.
    const component = {
      id: 1,
      name: "grid",
      created_at: "",
      updated_at: "",
      schema: {
        columns: {
          type: "bloks",
          pos: 0,
          restrict_components: true,
          restrict_type: "groups",
          component_whitelist: [],
          component_group_whitelist: ["uuid-heros"],
        },
      },
    };

    const result = generateComponentFile(
      component as any,
      undefined,
      undefined,
      new Map([["uuid-heros", "herosFolder"]]),
    );

    expect(result).toContain("import { herosFolder } from '../folders';");
    expect(result).toContain("allow: [");
    expect(result).toContain("herosFolder,");
    expect(result).not.toContain("allow: []");
    expect(result).not.toContain("component_whitelist");
    expect(result).not.toContain("component_group_whitelist");
  });

  it("should map a component_denylist back to deny and round-trip it on push", () => {
    const component = {
      id: 1,
      name: "page",
      created_at: "",
      updated_at: "",
      schema: {
        body: {
          type: "bloks",
          pos: 0,
          restrict_components: true,
          restrict_type: "",
          component_denylist: ["banner"],
        },
      },
    };

    const result = generateComponentFile(component as any);

    expect(result).toContain("deny: [");
    expect(result).toContain("'banner',");
    expect(result).not.toContain("component_denylist");
    expect(result).not.toContain("restrict_components");

    // Push the emitted config back: the denylist and its flags must reappear.
    const { value } = mapFieldToWire({ name: "body", type: "bloks", pos: 0, deny: ["banner"] });
    expect(value).toEqual({
      type: "bloks",
      pos: 0,
      component_denylist: ["banner"],
      restrict_components: true,
      restrict_type: "",
    });
  });

  it("should drop a denylist the editor ignores beside a non-empty whitelist", () => {
    // The editor never consults the denylist while the allow list is non-empty, so
    // the list is not in force and `defineField` rejects the pair. Emitting both
    // would generate a schema the next push cannot load.
    const component = {
      id: 1,
      name: "page",
      created_at: "",
      updated_at: "",
      schema: {
        body: {
          type: "bloks",
          pos: 0,
          restrict_components: true,
          restrict_type: "",
          component_whitelist: ["teaser", "banner"],
          component_denylist: ["banner"],
        },
      },
    };

    const result = generateComponentFile(component as any);

    expect(result).toContain("allow: [");
    expect(result).not.toContain("deny: [");
    expect(result).not.toContain("component_whitelist");
    expect(result).not.toContain("component_denylist");
  });

  it("should drop a denylist on a field type that has no denylist", () => {
    // A `text` field cannot carry a `deny` — `defineField` rejects it — so emitting
    // one would make the push that follows `schema init` fail to load the schema.
    const component = {
      id: 1,
      name: "page",
      created_at: "",
      updated_at: "",
      schema: {
        title: { type: "text", pos: 0, component_denylist: ["banner"] },
      },
    };

    const result = generateComponentFile(component as any);

    expect(result).not.toContain("deny");
    expect(result).not.toContain("component_denylist");
  });

  it("should resolve a group denylist to deny: [folderVar] and import the folder", () => {
    const component = {
      id: 1,
      name: "landing",
      created_at: "",
      updated_at: "",
      schema: {
        body: {
          type: "bloks",
          pos: 0,
          restrict_components: true,
          restrict_type: "groups",
          component_group_denylist: ["uuid-legacy"],
        },
      },
    };

    const result = generateComponentFile(
      component as any,
      undefined,
      undefined,
      new Map([["uuid-legacy", "legacyFolder"]]),
    );

    expect(result).toContain("import { legacyFolder } from '../folders';");
    expect(result).toContain("deny: [");
    expect(result).toContain("legacyFolder,");
    expect(result).not.toContain("component_group_denylist");
    expect(result).not.toContain("restrict_components");
  });

  it("should drop a group denylist the editor ignores beside a non-empty group whitelist", () => {
    // Same precedence as the block-name dimension: the group denylist is never
    // consulted while the group whitelist has entries, so it is not in force and
    // its unresolvable uuid costs nothing.
    const component = {
      id: 1,
      name: "landing",
      created_at: "",
      updated_at: "",
      schema: {
        body: {
          type: "bloks",
          pos: 0,
          restrict_components: true,
          restrict_type: "groups",
          component_group_whitelist: ["uuid-heros"],
          component_group_denylist: ["uuid-unknown"],
        },
      },
    };

    const result = generateComponentFile(
      component as any,
      undefined,
      undefined,
      new Map([["uuid-heros", "herosFolder"]]),
    );

    expect(result).toContain("allow: [");
    expect(result).toContain("herosFolder,");
    expect(result).not.toContain("deny");
    expect(result).not.toContain("component_group_whitelist");
    expect(result).not.toContain("component_group_denylist");
  });

  it("should keep a group denylist raw when its uuid does not resolve to a folder ref", () => {
    // Emitting nothing would drop a restriction that *is* in force, so a deny-only
    // field whose uuid is unknown keeps its wire form rather than losing the list.
    const component = {
      id: 1,
      name: "landing",
      created_at: "",
      updated_at: "",
      schema: {
        body: {
          type: "bloks",
          pos: 0,
          restrict_components: true,
          restrict_type: "groups",
          component_group_denylist: ["uuid-unknown"],
        },
      },
    };

    const result = generateComponentFile(component as any, undefined, undefined, new Map());

    expect(result).toContain("component_group_denylist");
    expect(result).toContain("restrict_components: true,");
    expect(result).not.toContain("deny:");
  });

  it("should keep a disabled restriction disabled instead of mapping a stale denylist to deny", () => {
    const component = {
      id: 1,
      name: "page",
      created_at: "",
      updated_at: "",
      schema: {
        body: {
          type: "bloks",
          pos: 0,
          restrict_components: false,
          component_denylist: ["banner"],
        },
      },
    };

    const result = generateComponentFile(component as any);

    expect(result).toContain("restrict_components: false,");
    expect(result).not.toContain("deny");
    expect(result).not.toContain("component_denylist");
  });

  it("should keep `restrict_components: true` when no list is in force", () => {
    // Regression: this was treated as a wire byproduct that `allow` re-derives on
    // push, but with an empty `component_whitelist` there is no `allow` to emit and
    // so nothing re-derives it. Dropping it switched the restriction off on the
    // round-trip, turning "restricted, nothing selected" into "unrestricted".
    const component = {
      id: 1,
      name: "landing",
      created_at: "",
      updated_at: "",
      schema: {
        body: {
          type: "bloks",
          pos: 0,
          restrict_components: true,
          component_whitelist: [],
        },
      },
    };

    const result = generateComponentFile(component as any);

    expect(result).toContain("defineField('body', {");
    expect(result).toContain("restrict_components: true,");
    // The empty list carries no dimension, so it is not emitted either way.
    expect(result).not.toContain("component_whitelist");
    expect(result).not.toContain("allow");
  });

  it("should not emit restriction keys for a field type that does not own them", () => {
    // The Management API stores a component schema as an opaque blob, so a space
    // can hold a stray `restrict_components` on an `asset` field. `defineField`
    // rejects an option the field type does not own, so emitting it verbatim
    // generated code that did not compile.
    const component = {
      id: 1,
      name: "landing",
      created_at: "",
      updated_at: "",
      schema: {
        disabled_pic: { type: "asset", pos: 0, restrict_components: false, restrict_type: "" },
        active_pic: { type: "asset", pos: 1, restrict_components: true, restrict_type: "" },
        tagged_pic: {
          type: "asset",
          pos: 2,
          restrict_type: "tags",
          component_tag_whitelist: [1],
        },
        tagged_text: { type: "text", pos: 3, component_tag_whitelist: [1] },
        grouped_pic: { type: "asset", pos: 4, component_group_whitelist: ["uuid"] },
      },
    };

    const result = generateComponentFile(component as any);

    expect(result).not.toContain("restrict_components");
    expect(result).not.toContain("restrict_type");
    // The tag lists reach the output through the untouched-key passthrough rather
    // than the restriction branches, so they need the same guard.
    expect(result).not.toContain("component_tag_whitelist");
    expect(result).not.toContain("component_group_whitelist");
  });

  it("should keep a disabled restriction disabled instead of mapping a stale name whitelist to allow", () => {
    // A field whose restriction is off can still store a whitelist. Emitting it as
    // `allow` would make push re-derive `restrict_components: true`, silently
    // restricting what editors may insert.
    const component = {
      id: 1,
      name: "page",
      created_at: "",
      updated_at: "",
      schema: {
        body: {
          type: "bloks",
          pos: 0,
          restrict_components: false,
          component_whitelist: ["hero"],
        },
      },
    };

    const result = generateComponentFile(component as any);

    expect(result).toContain("restrict_components: false,");
    expect(result).not.toContain("allow");
    expect(result).not.toContain("component_whitelist");

    // Push the emitted config back: the restriction must still be off.
    const { value } = mapFieldToWire({
      name: "body",
      type: "bloks",
      pos: 0,
      restrict_components: false,
    });
    expect(value).toEqual({ type: "bloks", pos: 0, restrict_components: false });
  });

  it("should keep a disabled restriction disabled instead of mapping a stale group whitelist to allow", () => {
    const component = {
      id: 1,
      name: "page",
      created_at: "",
      updated_at: "",
      schema: {
        body: {
          type: "bloks",
          pos: 0,
          restrict_components: false,
          restrict_type: "groups",
          component_group_whitelist: ["uuid-heros"],
        },
      },
    };

    const result = generateComponentFile(
      component as any,
      undefined,
      undefined,
      new Map([["uuid-heros", "herosFolder"]]),
    );

    expect(result).toContain("restrict_components: false,");
    expect(result).toContain("restrict_type: 'groups',");
    expect(result).not.toContain("allow");
    expect(result).not.toContain("component_group_whitelist");
    // No `allow` means no folder ref, so the folders import must not appear.
    expect(result).not.toContain("herosFolder");

    const { value } = mapFieldToWire({
      name: "body",
      type: "bloks",
      pos: 0,
      restrict_components: false,
      restrict_type: "groups",
    });
    expect(value).toEqual({
      type: "bloks",
      pos: 0,
      restrict_components: false,
      restrict_type: "groups",
    });
  });

  it("should omit empty array fields on blocks and fields", () => {
    const component = {
      id: 1,
      name: "hero",
      created_at: "",
      updated_at: "",
      internal_tag_ids: [],
      schema: {
        body: { type: "bloks", pos: 0, component_whitelist: [] },
      },
    };

    const result = generateComponentFile(component as any);

    expect(result).not.toContain("internal_tag_ids");
    expect(result).not.toContain("component_whitelist");
    expect(result).not.toContain("allow: []");
    expect(result).not.toContain(": [],");
  });

  it("should keep a raw group whitelist when a uuid has no known folder var", () => {
    const component = {
      id: 1,
      name: "landing",
      created_at: "",
      updated_at: "",
      schema: {
        body: {
          type: "bloks",
          pos: 0,
          restrict_components: true,
          restrict_type: "groups",
          component_group_whitelist: ["uuid-unknown"],
        },
      },
    };

    const result = generateComponentFile(
      component as any,
      undefined,
      undefined,
      new Map([["uuid-heros", "herosFolder"]]),
    );

    expect(result).toContain("component_group_whitelist");
    expect(result).toContain("restrict_type: 'groups',");
    expect(result).not.toContain("from '../folders'");
  });

  it("should combine the block's own folder and a whitelist folder into one import at the right depth", () => {
    const component = {
      id: 1,
      name: "hero",
      created_at: "",
      updated_at: "",
      component_group_uuid: "uuid-heros",
      schema: {
        related: {
          type: "bloks",
          pos: 0,
          restrict_components: true,
          restrict_type: "groups",
          component_group_whitelist: ["uuid-marketing"],
        },
      },
    };

    const result = generateComponentFile(
      component as any,
      undefined,
      { varName: "herosFolder", segments: ["layout", "heros"] },
      new Map([
        ["uuid-heros", "herosFolder"],
        ["uuid-marketing", "marketingFolder"],
      ]),
    );

    // Block lives at blocks/layout/heros/hero.ts -> three levels up to folders.ts.
    expect(result).toContain("import { herosFolder, marketingFolder } from '../../../folders';");
    expect(result).toContain("folder: herosFolder,");
    expect(result).toContain("allow: [");
    expect(result).toContain("marketingFolder,");
  });

  it("should drop component_group_uuid by default (group encoded by directory)", () => {
    const component = {
      id: 1,
      name: "hero",
      created_at: "",
      updated_at: "",
      component_group_uuid: "resolved-uuid",
      schema: {},
    };

    const result = generateComponentFile(component as any);

    expect(result).not.toContain("component_group_uuid");
  });

  it("should strip API-only fields but preserve user-settable fields", () => {
    const component = {
      id: 1,
      name: "hero",
      created_at: "",
      updated_at: "",
      internal_tag_ids: [10, 20],
      metadata: { some: "data" },
      schema: { title: { type: "text", pos: 0 } },
    };

    const result = generateComponentFile(component as any);

    expect(result).toContain("internal_tag_ids");
    expect(result).not.toContain("metadata");
    expect(result).toContain("name: 'hero',");
  });

  it("should round-trip field option keys that are not identifiers", () => {
    const custom = {
      "weird key": "x",
      "a: 1, injected: (() => 1)(), b": 1,
      "it's": { "nested}\nkey": true },
    };
    const component = {
      id: 1,
      name: "hero",
      schema: { title: { type: "text", pos: 0, custom } },
    };

    const block = evaluateBlockFile(generateComponentFile(component as any));

    expect(block).toMatchObject({ fields: [{ custom }] });
  });

  it("should drop options a layout field does not own", () => {
    const component = {
      id: 1,
      name: "form",
      schema: {
        details: {
          type: "section",
          pos: 0,
          keys: ["title"],
          display_name: "Details",
          required: true,
          max_length: 10,
          translatable: true,
        },
        "tab-1": { type: "tab", pos: 1, keys: ["title"], required: false },
        legacy: { type: "group", pos: 2, regex: "x" },
        title: { type: "text", pos: 3, required: true, max_length: 10 },
      },
    };

    const block = evaluateBlockFile(generateComponentFile(component as any));

    expect(block).toEqual({
      name: "form",
      fields: [
        { name: "details", type: "section", keys: ["title"], display_name: "Details" },
        { name: "tab-1", type: "tab", keys: ["title"] },
        { name: "legacy", type: "group" },
        { name: "title", type: "text", required: true, max_length: 10 },
      ],
    });
  });

  it("should make conditional required modifications on a layout field not required in place", () => {
    const rule_conditions = [
      {
        validated_object: { type: "field", field_key: "show", field_attr: "value" },
        validation: "not_empty",
      },
    ];
    const component = {
      id: 1,
      name: "form",
      schema: {
        details: {
          type: "section",
          pos: 0,
          conditional_settings: [
            {
              rule_match: "any",
              rule_conditions,
              modifications: [{ required: true }, { display: "hide" }],
            },
            { rule_match: "any", rule_conditions, modifications: [{ display: "hide" }] },
          ],
        },
        "tab-1": {
          type: "tab",
          pos: 1,
          conditional_settings: [
            {
              rule_match: "any",
              rule_conditions,
              modifications: [{ display: "hide", required: true }],
            },
          ],
        },
        title: {
          type: "text",
          pos: 2,
          conditional_settings: [
            { rule_match: "any", rule_conditions, modifications: [{ required: true }] },
          ],
        },
      },
    };

    const block = evaluateBlockFile(generateComponentFile(component as any));

    expect(block).toEqual({
      name: "form",
      fields: [
        {
          name: "details",
          type: "section",
          conditional_settings: [
            {
              rule_match: "any",
              rule_conditions,
              modifications: [{ required: false }, { display: "hide" }],
            },
            { rule_match: "any", rule_conditions, modifications: [{ display: "hide" }] },
          ],
        },
        {
          name: "tab-1",
          type: "tab",
          conditional_settings: [
            {
              rule_match: "any",
              rule_conditions,
              modifications: [{ display: "hide", required: false }],
            },
          ],
        },
        {
          name: "title",
          type: "text",
          conditional_settings: [
            { rule_match: "any", rule_conditions, modifications: [{ required: true }] },
          ],
        },
      ],
    });
  });

  it("should generate camelCase variable name from snake_case component name", () => {
    const result = generateComponentFile({
      id: 1,
      name: "teaser_list",
      created_at: "",
      updated_at: "",
      schema: {},
    } as any);
    expect(result).toContain("export const teaserListBlock");
  });
});

describe("generateDatasourceFile", () => {
  it("should generate a defineDatasource() file", () => {
    const datasource = {
      id: 1,
      name: "Categories",
      slug: "categories",
      created_at: "",
      updated_at: "",
    };

    const result = generateDatasourceFile(datasource as any);

    expect(result).toContain("import { defineDatasource } from '@storyblok/schema';");
    expect(result).toContain("export const categoriesDatasource = defineDatasource({");
    expect(result).toContain("  name: 'Categories',");
    expect(result).toContain("  slug: 'categories',");
  });

  it("should omit empty-array fields such as dimensions", () => {
    const datasource = {
      id: 1,
      name: "Categories",
      slug: "categories",
      dimensions: [],
      created_at: "",
      updated_at: "",
    };

    const result = generateDatasourceFile(datasource as any);

    expect(result).not.toContain("dimensions");
  });

  it("should keep non-empty dimensions", () => {
    const datasource = {
      id: 1,
      name: "Categories",
      slug: "categories",
      dimensions: [{ name: "de", entry_value: "de" }],
    };

    const result = generateDatasourceFile(datasource as any);

    expect(result).toContain("dimensions");
  });
});

describe("generateSchemaFile", () => {
  it("should generate schema.ts exporting { blocks, datasources }", () => {
    const components = [{ name: "page" }, { name: "hero" }, { name: "teaser_list" }] as any[];
    const datasources = [{ name: "Categories", slug: "categories" }] as any[];

    const result = generateSchemaFile(
      resolveComponents(components, [[], ["Layout"], []]),
      resolveDatasources(datasources),
    );

    expect(result).toContain("import { defineSchema } from '@storyblok/schema';");
    expect(result).toContain(
      "import type { Schema as InferSchema, Story as InferStory } from '@storyblok/schema';",
    );
    expect(result).toContain("import { pageBlock } from './blocks/page';");
    // Grouped block imported from its group subdirectory (segment verbatim)
    expect(result).toContain("import { heroBlock } from './blocks/Layout/hero';");
    expect(result).toContain("import { teaserListBlock } from './blocks/teaser-list';");
    expect(result).toContain("import { categoriesDatasource } from './datasources/categories';");

    expect(result).toContain("export const schema = defineSchema({");
    expect(result).toContain("});");
    expect(result).toContain("  blocks: {");
    expect(result).toContain("    pageBlock,");
    expect(result).toContain("  datasources: {");
    expect(result).toContain("    categoriesDatasource,");
    expect(result).not.toContain("blockFolders");

    expect(result).toContain("export type Schema = InferSchema<typeof schema>;");
    // Field plugins are threaded through the story types so registering one
    // later does not require rewiring every consumer.
    expect(result).toContain("export type FieldPlugins = Schema['fieldPlugins'];");
    expect(result).toContain("export type Story = InferStory<Blocks, FieldPlugins>;");
    expect(result).toContain("export type StoryMapi = InferStoryMapi<Blocks, FieldPlugins>;");
    expect(result).toContain("export type Block<TName extends Blocks['name']> = BlockContent<");
    expect(result).toContain("export type AnyBlock = BlockContent<Blocks, Blocks, FieldPlugins>;");
  });

  it("should omit empty sections from the schema object", () => {
    const result = generateSchemaFile(
      resolveComponents([{ name: "page" }] as any[], [[]]),
      resolveDatasources([]),
    );

    expect(result).toContain("  blocks: {");
    expect(result).not.toContain("  datasources: {");
  });
});

describe("componentFileName", () => {
  it("keeps well-formed names unchanged", () => {
    expect(componentFileName("teaser_list")).toBe("teaser-list");
    expect(componentFileName("page")).toBe("page");
  });

  it("strips characters that are not filesystem/shell-safe", () => {
    expect(componentFileName("Interaktion & CTAs")).toBe("interaktion-ctas");
    expect(componentFileName("A+B (C)")).toBe("a-b-c");
  });
});

describe("componentVarName / datasourceVarName", () => {
  it("keeps well-formed names unchanged", () => {
    expect(componentVarName("teaser_list")).toBe("teaserListBlock");
    expect(datasourceVarName("Categories")).toBe("categoriesDatasource");
  });

  it("strips characters that are invalid in JS identifiers", () => {
    expect(datasourceVarName("Colors & Sizes")).toBe("colorsSizesDatasource");
    expect(datasourceVarName("Colors / Sizes")).toBe("colorsSizesDatasource");
    // Symbols with no surrounding space are stripped (not treated as word
    // boundaries), so `A` and `B` merge — still a valid identifier.
    expect(datasourceVarName("A+B (C)")).toBe("abCDatasource");
  });

  it("prefixes a leading digit so the identifier is valid", () => {
    expect(datasourceVarName("123 items")).toBe("_123ItemsDatasource");
  });

  it("falls back to `_` when the name has no identifier-safe characters", () => {
    expect(datasourceVarName("&&&")).toBe("_Datasource");
  });
});

describe("resolveVarNames", () => {
  it("leaves distinct names untouched", () => {
    expect(resolveVarNames(["page", "hero"], componentVarName)).toEqual(["pageBlock", "heroBlock"]);
  });

  it("appends a numeric suffix when sanitized names collide", () => {
    expect(resolveVarNames(["Colors & Sizes", "Colors / Sizes"], datasourceVarName)).toEqual([
      "colorsSizesDatasource",
      "colorsSizesDatasource2",
    ]);
  });
});

describe("resolveFileNames", () => {
  it("leaves distinct file names untouched", () => {
    expect(resolveFileNames(["page", "hero"])).toEqual(["page", "hero"]);
  });

  it("appends a -N suffix when kebab-collapsed names collide", () => {
    // `hero_cta` and `hero-cta` both kebab to `hero-cta`.
    expect(resolveFileNames(["hero-cta", "hero-cta", "hero-cta"])).toEqual([
      "hero-cta",
      "hero-cta-2",
      "hero-cta-3",
    ]);
  });

  it("scopes uniqueness per directory so different dirs may share a name", () => {
    // Same file name in different group directories does not collide on disk.
    expect(resolveFileNames(["hero", "hero", "hero"], ["group-a", "group-b", "group-a"])).toEqual([
      "hero",
      "hero",
      "hero-2",
    ]);
  });
});

describe("generateSchemaFile with colliding block file names", () => {
  it("imports each block from a unique path scoped per group directory", () => {
    // `hero_cta` and `hero-cta` are distinct component names that both kebab to
    // `hero-cta`; ungrouped, so they share the blocks root and must not collide.
    const components = [
      { id: 1, name: "hero_cta", created_at: "", updated_at: "", schema: {} },
      { id: 2, name: "hero-cta", created_at: "", updated_at: "", schema: {} },
    ] as any[];

    const result = generateSchemaFile(
      resolveComponents(components, [[], []]),
      resolveDatasources([]),
    );

    expect(result).toContain("from './blocks/hero-cta';");
    expect(result).toContain("from './blocks/hero-cta-2';");
  });
});

describe("generateComponentFile with explicit var name", () => {
  it("uses the provided var name for the export", () => {
    const result = generateComponentFile(
      { id: 1, name: "hero", created_at: "", updated_at: "", schema: {} } as any,
      "heroBlock2",
    );
    expect(result).toContain("export const heroBlock2 = defineBlock({");
  });
});

describe("resolveFolders / generateFoldersFile", () => {
  it("should generate a folders.ts with nested defineFolder consts, parent-first", () => {
    const layout = { id: 1, uuid: "u1", name: "Layout", parent_id: null, parent_uuid: null };
    const heros = { id: 2, uuid: "u2", name: "Heros", parent_id: 1, parent_uuid: "u1" };
    const resolved = resolveFolders([heros, layout] as any); // input order must not matter
    const code = generateFoldersFile(resolved);

    expect(code).toContain("import { defineFolder } from '@storyblok/schema';");
    expect(code).toContain(`export const layoutFolder = defineFolder({\n  name: 'Layout',\n});`);
    expect(code).toContain(
      `export const herosFolder = defineFolder({\n  name: 'Heros',\n  parent: layoutFolder,\n});`,
    );
    expect(code.indexOf("layoutFolder")).toBeLessThan(code.indexOf("herosFolder"));
  });

  it("dedupes folder var names via resolveVarNames", () => {
    const a = { id: 1, uuid: "u1", name: "Colors & Sizes", parent_id: null, parent_uuid: null };
    const b = { id: 2, uuid: "u2", name: "Colors / Sizes", parent_id: null, parent_uuid: null };
    const resolved = resolveFolders([a, b] as any);

    expect(resolved.map((r) => r.varName)).toEqual(["colorsSizesFolder", "colorsSizesFolder2"]);
  });
});

describe("generateComponentFile with a folder ref", () => {
  it("should emit folder refs on grouped component files", () => {
    const component = { name: "hero", schema: {}, component_group_uuid: "u2" } as any;
    const code = generateComponentFile(component, "heroBlock", {
      varName: "herosFolder",
      segments: ["layout", "heros"],
    });

    expect(code).toContain("import { herosFolder } from '../../../folders';");
    expect(code).toContain("folder: herosFolder,");
    expect(code).not.toContain("component_group_uuid");
  });

  it("should not emit a folder import or ref for ungrouped components", () => {
    const component = { name: "hero", schema: {} } as any;
    const code = generateComponentFile(component, "heroBlock");

    expect(code).not.toContain("folders';");
    expect(code).not.toContain("folder:");
  });

  it("uses a single '../folders' import for a root-level grouped block", () => {
    const component = { name: "hero", schema: {}, component_group_uuid: "u1" } as any;
    const code = generateComponentFile(component, "heroBlock", {
      varName: "layoutFolder",
      segments: ["layout"],
    });

    expect(code).toContain("import { layoutFolder } from '../../folders';");
  });
});

describe("generateSchemaFile with folders", () => {
  it("should register folders in the generated schema file", () => {
    const layout = { id: 1, uuid: "u1", name: "Layout", parent_id: null, parent_uuid: null };
    const resolvedFolders = resolveFolders([layout] as any);

    const result = generateSchemaFile(
      resolveComponents([], []),
      resolveDatasources([]),
      resolvedFolders,
    );

    expect(result).toContain("import { layoutFolder } from './folders';");
    expect(result).toContain("  folders: {");
    expect(result).toContain("    layoutFolder,");
  });

  it("should omit folders from schema.ts when there are none", () => {
    const result = generateSchemaFile(resolveComponents([], []), resolveDatasources([]));

    expect(result).not.toContain("folders:");
    expect(result).not.toContain("./folders");
  });

  it("should omit the block helpers when the space has no components", () => {
    const result = generateSchemaFile(resolveComponents([], []), resolveDatasources([]));

    // Both helpers index into `Blocks`, which has no members to index.
    expect(result).not.toContain("export type Block<");
    expect(result).not.toContain("export type AnyBlock");
  });

  it("should omit the BlockContent import when the space has no components", () => {
    const result = generateSchemaFile(resolveComponents([], []), resolveDatasources([]));

    // `BlockContent` is only referenced by the block helpers, which are omitted
    // here. Importing it anyway trips `noUnusedLocals` in the new project.
    expect(result).not.toContain("BlockContent");
    expect(result).toContain(
      "import type { MapiStory as InferStoryMapi } from '@storyblok/schema';",
    );
  });
});

describe("generateSchemaFile with colliding datasources", () => {
  it("imports and keys each datasource under a unique identifier", () => {
    const datasources = [
      { name: "Colors & Sizes", slug: "colors-sizes" },
      { name: "Colors / Sizes", slug: "colors-slash-sizes" },
    ] as any[];

    const result = generateSchemaFile(resolveComponents([], []), resolveDatasources(datasources));

    expect(result).toContain("import { colorsSizesDatasource } from './datasources/colors-sizes';");
    expect(result).toContain(
      "import { colorsSizesDatasource2 } from './datasources/colors-slash-sizes';",
    );
    expect(result).toContain("    colorsSizesDatasource,");
    expect(result).toContain("    colorsSizesDatasource2,");
  });

  it("imports each datasource from a unique path when slugs kebab-collapse to the same file name", () => {
    // Distinct slugs `colors-sizes` and `colors_sizes` both kebab to `colors-sizes`.
    const datasources = [
      { name: "Colors A", slug: "colors-sizes" },
      { name: "Colors B", slug: "colors_sizes" },
    ] as any[];

    const result = generateSchemaFile(resolveComponents([], []), resolveDatasources(datasources));

    expect(result).toContain("from './datasources/colors-sizes';");
    expect(result).toContain("from './datasources/colors-sizes-2';");
  });
});
