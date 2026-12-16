import { describe, expect, it } from "vitest";
import { storyblokColorField } from "../field-plugins/storyblok-color-field";
import { defineBlock } from "../helpers/define-block";
import { hideWhen, requiredWhen } from "../helpers/define-condition";
import { defineDatasource } from "../helpers/define-datasource";
import { defineField } from "../helpers/define-field";
import { defineFolder } from "../helpers/define-folder";
import type { SchemaBlockLike, SchemaDatasourceLike } from "./shapes";
import { validateSchema } from "./validate-schema";

const colors = defineDatasource({ name: "Colors", slug: "colors" });
const teaser = defineBlock({ name: "teaser", fields: [defineField("text", { type: "text" })] });
const page = defineBlock({
  name: "page",
  is_root: true,
  fields: [
    defineField("body", { type: "bloks", allow: [teaser] }),
    defineField("theme", { type: "option", datasource: colors }),
  ],
});

const codesFor = (result: { issues: { code: string }[] }) => result.issues.map((i) => i.code);

describe("validateSchema", () => {
  it("passes a valid schema with resolvable allow and datasource refs", () => {
    const result = validateSchema({ blocks: { page, teaser }, datasources: { colors } });
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
  });

  // The Management API rejects an unknown field type on push, so catching it
  // offline is the whole point of validating first. Reached through plain
  // JavaScript here, since `defineField` rejects it at compile time.
  it("flags a field whose type is not a known field type", () => {
    const block: SchemaBlockLike = {
      name: "hero",
      fields: [{ name: "broken", type: "not_a_real_field_type" }],
    } as unknown as SchemaBlockLike;
    const result = validateSchema({ blocks: { block } });
    expect(result.ok).toBe(false);
    expect(codesFor(result)).toContain("unknown_field_type");
  });

  // The API reports a non-string type the same way it reports an unknown one:
  // `type: 123` fails the push with "has an invalid type: '123'".
  it("flags a field whose type is not a string", () => {
    const block: SchemaBlockLike = {
      name: "hero",
      fields: [{ name: "numeric", type: 123 }],
    } as unknown as SchemaBlockLike;
    const result = validateSchema({ blocks: { block } });
    expect(result.ok).toBe(false);
    expect(codesFor(result)).toContain("unknown_field_type");
    // Rendered as `123`, not `"123"`, so the message names the actual mistake.
    expect(result.issues[0]?.message).toContain("has unknown type 123.");
  });

  // The API reports these as "type can't be blank", a separate failure from an
  // unknown type, so they get their own code.
  it("flags a field that declares no type at all", () => {
    const block: SchemaBlockLike = {
      name: "hero",
      fields: [{ name: "typeless" }, { name: "nulled", type: null }],
    } as unknown as SchemaBlockLike;
    const result = validateSchema({ blocks: { block } });
    expect(result.ok).toBe(false);
    expect(codesFor(result)).toEqual(["missing_field_type", "missing_field_type"]);
    expect(result.issues[0]).toMatchObject({
      entity: "block:hero",
      path: ["blocks", "hero", "typeless", "type"],
    });
  });

  // The API folds a blank type into the same "type can't be blank" failure as
  // an absent one, so reporting it as an unknown type would misname it.
  it("treats a blank type as missing rather than unknown", () => {
    const block: SchemaBlockLike = {
      name: "hero",
      fields: [
        { name: "blank", type: "" },
        { name: "spaces", type: "   " },
      ],
    } as unknown as SchemaBlockLike;
    const result = validateSchema({ blocks: { block } });
    expect(codesFor(result)).toEqual(["missing_field_type", "missing_field_type"]);
  });

  // A field with no name has nothing to quote, so the message locates it by
  // index instead of reading `Field "undefined"`.
  it("locates a nameless field by index in the type message", () => {
    const block = { name: "hero", fields: [{}] } as unknown as SchemaBlockLike;
    const result = validateSchema({ blocks: [block] });
    const missingType = result.issues.find((issue) => issue.code === "missing_field_type");
    expect(missingType?.message).toContain('Field at index 0 in block "hero"');
  });

  it("flags duplicate block names", () => {
    const dup = defineBlock({ name: "teaser", fields: [] });
    const result = validateSchema({ blocks: [teaser, dup] });
    expect(result.ok).toBe(false);
    expect(codesFor(result)).toContain("duplicate_block_name");
  });

  // A block with no usable name has no identity: it cannot be pushed, nothing can
  // `allow` it, and there is no name to head its issues with. Report the missing
  // name against the schema instead of silently skipping the block.
  it("flags a block whose name is missing or blank", () => {
    const nameless: SchemaBlockLike = { fields: [] } as unknown as SchemaBlockLike;
    const blank: SchemaBlockLike = { name: "   ", fields: [] };
    const result = validateSchema({ blocks: [nameless, blank] });
    expect(result.ok).toBe(false);
    expect(codesFor(result)).toEqual(["invalid_block_name", "invalid_block_name"]);
    expect(result.issues.map((issue) => [issue.entity, issue.path])).toEqual([
      ["schema", ["blocks", 0]],
      ["schema", ["blocks", 1]],
    ]);
  });

  it("attributes a nameless block's field issues to the schema, located by index", () => {
    const nameless = { fields: [{ type: "text" }] } as unknown as SchemaBlockLike;
    const result = validateSchema({ blocks: [nameless] });
    const missingName = result.issues.find((issue) => issue.code === "missing_field_name");
    expect(missingName?.entity).toBe("schema");
    expect(missingName?.path).toEqual(["blocks", 0, 0]);
    expect(missingName?.message).toContain("the block at index 0");
  });

  it("flags a datasource whose slug is missing or blank", () => {
    const result = validateSchema({ blocks: {}, datasources: [{}, { slug: "" }] });
    expect(result.ok).toBe(false);
    expect(codesFor(result)).toEqual(["invalid_datasource_slug", "invalid_datasource_slug"]);
    expect(result.issues[0]).toMatchObject({ entity: "schema", path: ["datasources", 0] });
  });

  it("flags duplicate field names within a block", () => {
    // Build the block shape directly to bypass defineBlock's runtime guard.
    const block: SchemaBlockLike = {
      name: "dup",
      fields: [
        { name: "a", type: "text" },
        { name: "a", type: "textarea" },
      ],
    };
    const result = validateSchema({ blocks: [block] });
    expect(codesFor(result)).toContain("duplicate_field_name");
  });

  it("flags duplicate datasource slugs", () => {
    const dup = defineDatasource({ name: "Colors 2", slug: "colors" });
    const result = validateSchema({ blocks: {}, datasources: [colors, dup] });
    expect(codesFor(result)).toContain("duplicate_datasource_slug");
  });

  it("flags dimensions sharing a name or an entry_value", () => {
    const themes = defineDatasource({
      name: "Themes",
      slug: "themes",
      dimensions: [
        { name: "Light", entry_value: "light" },
        { name: "Light", entry_value: "bright" },
        { name: "Day", entry_value: "light" },
      ],
    });
    const result = validateSchema({ blocks: {}, datasources: [themes] });
    expect(codesFor(result)).toEqual([
      "duplicate_dimension_name",
      "duplicate_dimension_entry_value",
    ]);
    expect(result.issues[0]).toMatchObject({
      entity: "datasource:themes",
      path: ["datasources", "themes", "dimensions"],
    });
  });

  it("flags a dimension whose name or entry_value is missing or blank", () => {
    // Bypass defineDatasource, whose input type requires both keys.
    const themes: SchemaDatasourceLike = {
      name: "Themes",
      slug: "themes",
      dimensions: [{ name: "Dark" }, { name: "  ", entry_value: "" }],
    };
    const result = validateSchema({ blocks: {}, datasources: [themes] });
    expect(result.ok).toBe(false);
    expect(result.issues).toEqual([
      expect.objectContaining({
        code: "invalid_dimension_entry_value",
        path: ["datasources", "themes", "dimensions", 0, "entry_value"],
        entity: "datasource:themes",
      }),
      expect.objectContaining({
        code: "invalid_dimension_name",
        path: ["datasources", "themes", "dimensions", 1, "name"],
      }),
      expect.objectContaining({
        code: "invalid_dimension_entry_value",
        path: ["datasources", "themes", "dimensions", 1, "entry_value"],
      }),
    ]);
  });

  it("flags dimensions that are not an array or hold a non-object", () => {
    const notAnArray = { name: "Themes", slug: "themes", dimensions: "dark" } as unknown;
    const withNull = { name: "Sizes", slug: "sizes", dimensions: [null] } as unknown;
    const result = validateSchema({
      blocks: {},
      datasources: [notAnArray as SchemaDatasourceLike, withNull as SchemaDatasourceLike],
    });
    expect(result.issues).toEqual([
      expect.objectContaining({
        code: "invalid_datasource_dimensions",
        path: ["datasources", "themes", "dimensions"],
      }),
      expect.objectContaining({
        code: "invalid_dimension",
        path: ["datasources", "sizes", "dimensions", 0],
      }),
    ]);
  });

  it("reports a value shared by several dimensions once", () => {
    const themes = defineDatasource({
      name: "Themes",
      slug: "themes",
      dimensions: [
        { name: "Light", entry_value: "a" },
        { name: "Light", entry_value: "b" },
        { name: "Light", entry_value: "c" },
      ],
    });
    expect(codesFor(validateSchema({ blocks: {}, datasources: [themes] }))).toEqual([
      "duplicate_dimension_name",
    ]);
  });

  it("checks the dimensions of a datasource without a name", () => {
    const nameless = {
      slug: "themes",
      dimensions: [{ name: "", entry_value: "light" }],
    } as SchemaDatasourceLike;
    expect(codesFor(validateSchema({ blocks: {}, datasources: [nameless] }))).toEqual([
      "invalid_dimension_name",
      "invalid_datasource_name",
    ]);
  });

  it("accepts dimensions with distinct names and entry values", () => {
    const themes = defineDatasource({
      name: "Themes",
      slug: "themes",
      dimensions: [
        { name: "Light", entry_value: "light" },
        { name: "Dark", entry_value: "dark" },
      ],
    });
    expect(validateSchema({ blocks: {}, datasources: [themes] }).ok).toBe(true);
  });

  // Regression: `schema push` diffs datasources by `name`, so this pair aborts
  // the push (`Duplicate schema definitions: datasource name "Colors"`) even
  // though the slugs differ. `validateSchema` only tracked slugs, so `schema
  // validate` reported a clean schema and exited 0 right before that abort.
  it("flags two datasources claiming the same name", () => {
    const dup = defineDatasource({ name: "Colors", slug: "colors-2" });
    const result = validateSchema({ blocks: {}, datasources: [colors, dup] });
    expect(result.ok).toBe(false);
    expect(codesFor(result)).toEqual(["duplicate_datasource_name"]);
    // Attributed to the second claimant: that is the one that has to be renamed.
    expect(result.issues[0]).toMatchObject({
      entity: "datasource:colors-2",
      path: ["datasources", "colors-2", "name"],
    });
  });

  it("does not flag datasources with distinct names", () => {
    const other = defineDatasource({ name: "Sizes", slug: "sizes" });
    const result = validateSchema({ blocks: {}, datasources: [colors, other] });
    expect(result.ok).toBe(true);
  });

  it("flags a datasource whose name is missing or blank", () => {
    // Bypass defineDatasource, whose input type requires `name`.
    const nameless = { slug: "colors-2" } as SchemaDatasourceLike;
    const result = validateSchema({ blocks: {}, datasources: [colors, nameless] });
    expect(codesFor(result)).toEqual(["invalid_datasource_name"]);
    expect(result.issues[0]).toMatchObject({ entity: "datasource:colors-2" });
  });

  it("flags an allow reference to an unknown block", () => {
    const block = defineBlock({
      name: "page",
      fields: [defineField("body", { type: "bloks", allow: ["ghost"] })],
    });
    const result = validateSchema({ blocks: [block] });
    expect(result.ok).toBe(false);
    expect(codesFor(result)).toContain("unresolved_allow");
  });

  it("warns on a restrict_type the editor does not recognize", () => {
    const block = defineBlock({
      name: "page",
      fields: [defineField("body", { type: "bloks", restrict_type: "tag" })],
    });
    const result = validateSchema({ blocks: [block] });
    // A warning, not an error: the API never validates this key, so a real space
    // can hand back a value nothing recognizes.
    expect(result.ok).toBe(true);
    expect(codesFor(result)).toContain("unknown_restrict_type");
  });

  it("accepts every restrict_type the editor writes", () => {
    for (const restrict_type of ["", "components", "groups", "tags"]) {
      const block = defineBlock({
        name: "page",
        fields: [defineField("body", { type: "bloks", restrict_type })],
      });
      expect(codesFor(validateSchema({ blocks: [block] }))).not.toContain("unknown_restrict_type");
    }
  });

  // `defineField` rejects this shape; a schema read from a space can still carry it.
  it.each(["section", "tab", "group"] as const)("flags a required %s field", (type) => {
    const block = defineBlock({
      name: "page",
      fields: [{ name: "layout", type, required: true }],
    });
    const result = validateSchema({ blocks: [block] });
    expect(result.ok).toBe(false);
    expect(result.issues).toEqual([
      expect.objectContaining({
        code: "required_layout_field",
        path: ["blocks", "page", "layout", "required"],
      }),
    ]);
  });

  it("warns about a layout field required by a condition", () => {
    const block = defineBlock({
      name: "page",
      fields: [
        {
          name: "details",
          type: "section",
          conditional_settings: [{ rule_match: "any", modifications: [{ required: true }] }],
        },
      ],
    });
    const result = validateSchema({ blocks: [block] });
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([
      expect.objectContaining({
        severity: "warning",
        code: "required_layout_field",
        path: ["blocks", "page", "details", "conditional_settings"],
      }),
    ]);
  });

  it("flags both a static and a conditional `required` on the same layout field", () => {
    const block = defineBlock({
      name: "page",
      fields: [
        {
          name: "details",
          type: "section",
          required: true,
          conditional_settings: [{ modifications: [{ required: true }] }],
        },
      ],
    });
    expect(validateSchema({ blocks: [block] }).issues).toEqual([
      expect.objectContaining({
        severity: "error",
        path: ["blocks", "page", "details", "required"],
      }),
      expect.objectContaining({
        severity: "warning",
        path: ["blocks", "page", "details", "conditional_settings"],
      }),
    ]);
  });

  it("does not throw on malformed conditional settings", () => {
    const block = {
      name: "page",
      fields: [
        {
          name: "details",
          type: "section",
          conditional_settings: [{ modifications: { required: true } }],
        },
      ],
    } as unknown as SchemaBlockLike;
    expect(() => validateSchema({ blocks: [block] })).not.toThrow();
  });

  it("warns about a conditional `required` in any position", () => {
    const block = defineBlock({
      name: "page",
      fields: [
        {
          name: "details",
          type: "section",
          conditional_settings: [
            hideWhen({ field: "title", is: "empty" }),
            requiredWhen({ field: "title", is: "not_empty" }),
          ],
        },
        {
          name: "tab-1",
          type: "tab",
          conditional_settings: [{ modifications: [{ display: "hide" }, { required: true }] }],
        },
        defineField("title", { type: "text" }),
      ],
    });
    expect(validateSchema({ blocks: [block] }).issues).toEqual([
      expect.objectContaining({ path: ["blocks", "page", "details", "conditional_settings"] }),
      expect.objectContaining({ path: ["blocks", "page", "tab-1", "conditional_settings"] }),
    ]);
  });

  it("accepts layout fields with required false or a hide condition", () => {
    const block = defineBlock({
      name: "page",
      fields: [
        { name: "tab-1", type: "tab", required: false },
        {
          name: "details",
          type: "section",
          conditional_settings: [{ modifications: [{ display: "hide" }, { required: false }] }],
        },
        defineField("title", { type: "text", required: true }),
      ],
    });
    expect(validateSchema({ blocks: [block] }).issues).toEqual([]);
  });

  it.each([
    ["tab", "tab"],
    ["section", "group"],
  ] as const)("warns about a %s whose keys name no field in the same block", (type, label) => {
    const block: SchemaBlockLike = {
      name: "page",
      fields: [
        { name: "layout", type, keys: ["title", "ghost"] },
        { name: "title", type: "text" },
      ],
    };
    const other = defineBlock({ name: "other", fields: [defineField("ghost", { type: "text" })] });
    const result = validateSchema({ blocks: [block, other] });
    // A warning, not an error: a space can hold the old name of a renamed field.
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([
      {
        severity: "warning",
        code: "unresolved_keys",
        path: ["blocks", "page", "layout", "keys"],
        entity: "block:page",
        message: `Field "layout" in block "page" lists unknown field "ghost" in "keys". The editor shows a renamed or misspelled field outside this ${label}. Correct or remove the entry.`,
      },
    ]);
  });

  it("accepts a tab whose keys name a section", () => {
    const block = defineBlock({
      name: "page",
      fields: [
        defineField("tab-1", { type: "tab", keys: ["details"] }),
        defineField("details", { type: "section", keys: ["title"] }),
        defineField("title", { type: "text" }),
        defineField("tab-empty", { type: "tab", keys: [] }),
        defineField("tab-unset", { type: "tab" }),
      ],
    });
    expect(validateSchema({ blocks: [block] }).issues).toEqual([]);
  });

  // Changing a field's type in a space keeps the old type's options.
  it("ignores keys left over on a field that is not a tab or section", () => {
    const block: SchemaBlockLike = {
      name: "page",
      fields: [
        { name: "title", type: "text", keys: ["gone"] },
        { name: "legacy", type: "group", keys: ["gone"] },
      ],
    };
    expect(validateSchema({ blocks: [block] }).issues).toEqual([]);
  });

  it("ignores malformed keys", () => {
    const block = {
      name: "page",
      fields: [
        { name: "tab-1", type: "tab", keys: null },
        { name: "tab-2", type: "tab", keys: { title: true } },
        { name: "tab-3", type: "tab", keys: [1, null] },
      ],
    } as unknown as SchemaBlockLike;
    expect(validateSchema({ blocks: [block] }).issues).toEqual([]);
  });

  it("does not throw on fields that are not an array", () => {
    const block = {
      name: "page",
      fields: { title: { type: "text" } },
    } as unknown as SchemaBlockLike;
    expect(validateSchema({ blocks: [block] }).issues).toEqual([]);
  });

  it("flags a deny reference to an unknown block", () => {
    const block = defineBlock({
      name: "page",
      fields: [defineField("body", { type: "bloks", deny: ["ghost"] })],
    });
    const result = validateSchema({ blocks: [block] });
    expect(result.ok).toBe(false);
    expect(codesFor(result)).toContain("unresolved_deny");
  });

  it("does not flag a folder deny entry as unresolved", () => {
    const legacy = defineFolder({ name: "Legacy" });
    const block = defineBlock({
      name: "page",
      fields: [defineField("body", { type: "bloks", deny: [legacy] })],
    });
    const result = validateSchema({ blocks: [block] });
    expect(codesFor(result)).not.toContain("unresolved_deny");
  });

  it("does not flag a folder allow entry as unresolved", () => {
    const layout = defineFolder({ name: "Layout" });
    const block = defineBlock({
      name: "page",
      fields: [defineField("body", { type: "bloks", allow: [layout] })],
    });
    const result = validateSchema({ blocks: [block] });
    expect(codesFor(result)).not.toContain("unresolved_allow");
  });

  it("flags a field that mixes allow or deny with the wire keys they derive", () => {
    // Bypass defineField, whose signature rejects the combination at compile time.
    const block = {
      name: "page",
      fields: [
        { name: "body", type: "bloks", allow: ["teaser"], component_whitelist: ["teaser"] },
        { name: "aside", type: "bloks", deny: ["teaser"], restrict_components: true },
      ],
    } as SchemaBlockLike;
    const result = validateSchema({ blocks: [block, teaser] });
    expect(result.ok).toBe(false);
    expect(codesFor(result)).toEqual(["conflicting_restriction", "conflicting_restriction"]);
    expect(result.issues[0].path).toEqual(["blocks", "page", "body", "component_whitelist"]);
    expect(result.issues[1].path).toEqual(["blocks", "page", "aside", "restrict_components"]);
  });

  it("accepts raw tag lists beside a block name or folder restriction", () => {
    // Bypass defineField, whose signature rejects the raw tag lists.
    const block = {
      name: "page",
      fields: [
        {
          name: "body",
          type: "bloks",
          allow: ["teaser"],
          component_tag_whitelist: [5],
          component_tag_denylist: [7],
        },
      ],
    } as SchemaBlockLike;
    const result = validateSchema({ blocks: [block, teaser] });
    expect(codesFor(result)).not.toContain("conflicting_restriction");
  });

  it("flags raw tag lists beside a tag restriction, which derives them", () => {
    const block = {
      name: "page",
      fields: [
        { name: "body", type: "bloks", allow: [{ tag: "Marketing" }], component_tag_denylist: [7] },
      ],
    } as SchemaBlockLike;
    const result = validateSchema({ blocks: [block] });
    expect(codesFor(result)).toContain("conflicting_restriction");
  });

  it.each([
    { key: "allow", entry: null },
    { key: "deny", entry: 1 },
  ])("reports the other issues of a schema whose $key holds $entry", ({ key, entry }) => {
    // Bypass defineField, whose signature rejects the entry.
    const block = {
      name: "page",
      fields: [{ name: "body", type: "bloks", [key]: [entry], component_whitelist: ["teaser"] }],
    } as SchemaBlockLike;
    const result = validateSchema({ blocks: [block, teaser] });
    expect(result.ok).toBe(false);
    expect(codesFor(result)).toContain("conflicting_restriction");
  });

  it("flags a field whose allow mixes reference dimensions", () => {
    // Bypass defineField, which throws on the same combination.
    const block = {
      name: "page",
      fields: [{ name: "body", type: "bloks", allow: ["teaser", { tag: "Marketing" }] }],
    } as SchemaBlockLike;
    const result = validateSchema({ blocks: [block, teaser] });
    expect(result.ok).toBe(false);
    expect(codesFor(result)).toContain("mixed_restriction_dimensions");
  });

  it("does not flag an allow made only of tag references", () => {
    const block = {
      name: "page",
      fields: [{ name: "body", type: "bloks", allow: [{ tag: "Marketing" }] }],
    } as SchemaBlockLike;
    expect(codesFor(validateSchema({ blocks: [block] }))).toEqual([]);
  });

  it("flags a block that sets both tags and internal_tag_ids", () => {
    const block = {
      name: "page",
      tags: ["Marketing"],
      internal_tag_ids: ["123"],
      fields: [],
    } as SchemaBlockLike;
    const result = validateSchema({ blocks: [block] });
    expect(result.ok).toBe(false);
    expect(codesFor(result)).toEqual(["conflicting_block_tags"]);
    expect(result.issues[0].path).toEqual(["blocks", "page", "internal_tag_ids"]);
  });

  it("warns about an unknown icon name", () => {
    const block: SchemaBlockLike = { name: "hero", icon: "mouse-pionter" };
    const result = validateSchema({ blocks: [block] });
    // A warning, not an error: the editor can gain icons after a release.
    expect(result.ok).toBe(true);
    expect(result.issues).toMatchObject([
      {
        severity: "warning",
        code: "unknown_block_icon",
        path: ["blocks", "hero", "icon"],
        entity: "block:hero",
      },
    ]);
    expect(result.issues[0]?.message).toContain('Did you mean "mouse-pointer"?');
  });

  it("warns about an icon that is not a string", () => {
    const block = { name: "hero", icon: 123 } as unknown as SchemaBlockLike;
    expect(codesFor(validateSchema({ blocks: [block] }))).toEqual(["unknown_block_icon"]);
  });

  it("warns about a legacy icon name", () => {
    const result = validateSchema({
      blocks: [defineBlock({ name: "hero", icon: "block-tag", fields: [] })],
    });
    expect(result.ok).toBe(true);
    expect(result.issues).toMatchObject([
      {
        severity: "warning",
        code: "legacy_block_icon",
        path: ["blocks", "hero", "icon"],
        entity: "block:hero",
      },
    ]);
  });

  it("accepts a current icon name and an unset icon", () => {
    for (const icon of ["tag", "", null, undefined]) {
      expect(validateSchema({ blocks: [{ name: "hero", icon }] }).issues).toEqual([]);
    }
  });

  it("does not flag a block tagged by name alone", () => {
    const block = { name: "page", tags: ["Marketing"], fields: [] } as SchemaBlockLike;
    expect(codesFor(validateSchema({ blocks: [block] }))).toEqual([]);
  });

  it("does not flag the wire restriction keys used without allow or deny", () => {
    // They stay legal as a lower-level escape hatch on their own.
    const block = {
      name: "page",
      fields: [
        {
          name: "body",
          type: "bloks",
          component_whitelist: ["teaser"],
          restrict_components: true,
          restrict_type: "",
        },
      ],
    } as SchemaBlockLike;
    const result = validateSchema({ blocks: [block, teaser] });
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it("flags a datasource reference to an unknown datasource", () => {
    const block = defineBlock({
      name: "page",
      fields: [defineField("theme", { type: "option", datasource: "missing" })],
    });
    const result = validateSchema({ blocks: [block] });
    expect(codesFor(result)).toContain("unresolved_datasource");
  });

  it("resolves a self-referencing (circular) allow without error", () => {
    const section = defineBlock({
      name: "section",
      fields: [defineField("children", { type: "bloks", allow: ["section"] })],
    });
    const result = validateSchema({ blocks: { section } });
    expect(result.ok).toBe(true);
  });

  it("flags a field that is missing a string name (silently dropped by the wire mapper)", () => {
    // Bypass defineField's normalization to model malformed authored input.
    const block = { name: "broken", fields: [{ type: "text" }] } as unknown as SchemaBlockLike;
    const result = validateSchema({ blocks: [block] });
    expect(result.ok).toBe(false);
    expect(codesFor(result)).toContain("missing_field_name");
  });

  it("flags a field that is not an object", () => {
    const block = { name: "broken", fields: ["nope"] } as unknown as SchemaBlockLike;
    const result = validateSchema({ blocks: [block] });
    expect(result.ok).toBe(false);
    expect(codesFor(result)).toContain("invalid_field");
  });

  it("flags a custom field referencing an unregistered field plugin", () => {
    const block = defineBlock({
      name: "hero",
      fields: [defineField("bg", { type: "custom", field_type: "storyblok-colorpicker" })],
    });
    const result = validateSchema({ blocks: [block] });
    expect(result.ok).toBe(false);
    expect(codesFor(result)).toContain("unresolved_field_plugin");
  });

  it("resolves a custom field to a registered field plugin", () => {
    const block = defineBlock({
      name: "hero",
      fields: [defineField("bg", { type: "custom", field_type: "storyblok-colorpicker" })],
    });
    const result = validateSchema({ blocks: [block], fieldPlugins: { storyblokColorField } });
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
  });
});
