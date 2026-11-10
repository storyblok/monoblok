import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { defineBlock } from "../helpers/define-block";
import { hideWhen, requiredWhen } from "../helpers/define-condition";
import { defineField } from "../helpers/define-field";
import { defineFieldPlugin } from "../helpers/define-field-plugin";
import { defineFolder } from "../helpers/define-folder";
import { storyblokColorField } from "../field-plugins/storyblok-color-field";
import { validateStory } from "./validate-story";

const teaser = defineBlock({ name: "teaser", fields: [defineField("text", { type: "text" })] });
const page = defineBlock({
  name: "page",
  is_root: true,
  fields: [
    defineField("headline", { type: "text", required: true }),
    defineField("cover", { type: "asset" }),
    defineField("body", { type: "bloks", allow: [teaser] }),
  ],
});
const schema = { blocks: { page, teaser } };

const codesFor = (result: { issues: { code: string }[] }) => result.issues.map((i) => i.code);

describe("validateStory", () => {
  it("passes a well-formed story", () => {
    const result = validateStory(
      {
        content: {
          component: "page",
          headline: "Hello",
          body: [{ component: "teaser", text: "hi" }],
        },
      },
      schema,
    );
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it("errors on an unknown component", () => {
    const result = validateStory({ content: { component: "ghost" } }, schema);
    expect(result.ok).toBe(false);
    expect(codesFor(result)).toContain("unknown_component");
  });

  it("warns (but does not fail) on an unknown field", () => {
    const result = validateStory(
      {
        content: { component: "page", headline: "Hi", extra: "nope" },
      },
      schema,
    );
    expect(result.ok).toBe(true);
    expect(result.issues.some((i) => i.code === "unknown_field" && i.severity === "warning")).toBe(
      true,
    );
  });

  it("errors on a missing required field", () => {
    const result = validateStory({ content: { component: "page" } }, schema);
    expect(result.ok).toBe(false);
    expect(codesFor(result)).toContain("missing_required_field");
  });

  it("errors on a required field left as an empty string", () => {
    // The backend's required check is `field_value.blank?`, and `''.blank?` is
    // true, so an empty string is unset rather than a value.
    const result = validateStory({ content: { component: "page", headline: "" } }, schema);
    expect(result.ok).toBe(false);
    expect(codesFor(result)).toContain("missing_required_field");
  });

  it("errors on a required number left unset", () => {
    // A number field stores `''` when unset — the one case where the wire form
    // of "no value" is also a legal value for the type.
    const blocks = {
      page: defineBlock({
        name: "page",
        is_root: true,
        fields: [defineField("count", { type: "number", required: true })],
      }),
    };
    const result = validateStory({ content: { component: "page", count: "" } }, { blocks });
    expect(result.ok).toBe(false);
    expect(codesFor(result)).toContain("missing_required_field");
  });

  it("accepts an optional number left unset", () => {
    const blocks = {
      page: defineBlock({
        name: "page",
        is_root: true,
        fields: [defineField("count", { type: "number" })],
      }),
    };
    const result = validateStory({ content: { component: "page", count: "" } }, { blocks });
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it("errors on an invalid asset field value", () => {
    const result = validateStory(
      {
        content: { component: "page", headline: "Hi", cover: "not-an-asset" },
      },
      schema,
    );
    expect(result.ok).toBe(false);
    expect(codesFor(result)).toContain("invalid_value");
  });

  it("accepts a valid asset field value", () => {
    const result = validateStory(
      {
        content: {
          component: "page",
          headline: "Hi",
          cover: { fieldtype: "asset", id: null, alt: null, filename: "" },
        },
      },
      schema,
    );
    expect(result.ok).toBe(true);
  });

  it("recurses into nested bloks and reports unknown nested components", () => {
    const result = validateStory(
      {
        content: {
          component: "page",
          headline: "Hi",
          body: [{ component: "ghost" }],
        },
      },
      schema,
    );
    expect(result.ok).toBe(false);
    const unknown = result.issues.find((i) => i.code === "unknown_component");
    expect(unknown?.path).toEqual(["content", "body", 0, "component"]);
  });

  describe("custom field plugins", () => {
    const colorPlugin = defineFieldPlugin({
      fieldType: "storyblok-colorpicker",
      value: z.object({ color: z.string() }),
    });
    const pageWithPlugin = defineBlock({
      name: "page",
      is_root: true,
      fields: [
        defineField("headline", { type: "text", required: true }),
        defineField("accent", { type: "custom", field_type: "storyblok-colorpicker" }),
      ],
    });
    const pluginSchema = { blocks: { page: pageWithPlugin }, fieldPlugins: { colorPlugin } };

    const validatePluginValue = (value: unknown, validator: StandardSchemaV1) =>
      validateStory(
        { content: { component: "page", headline: "Hi", accent: value } },
        {
          blocks: { page: pageWithPlugin },
          fieldPlugins: {
            plugin: defineFieldPlugin({ fieldType: "storyblok-colorpicker", value: validator }),
          },
        },
      );

    it.each([
      { name: "string", validator: z.string(), value: "hello" },
      { name: "number", validator: z.number(), value: 0 },
      { name: "boolean", validator: z.boolean(), value: false },
      { name: "array", validator: z.array(z.string()), value: ["one", "two"] },
      { name: "empty array", validator: z.array(z.string()), value: [] },
      {
        name: "object",
        validator: z.strictObject({ color: z.string() }),
        value: { color: "#fff" },
      },
      {
        name: "object with only _uid metadata",
        validator: z.strictObject({ color: z.string() }),
        value: { _uid: "legacy-id", color: "#fff" },
      },
      {
        name: "object with a declared plugin property",
        validator: z.strictObject({ plugin: z.literal("p"), v: z.string() }),
        value: { plugin: "p", _uid: "legacy-id", v: "x" },
      },
      {
        name: "object with a numeric plugin property",
        validator: z.strictObject({ plugin: z.number(), color: z.string() }),
        value: { plugin: 42, color: "#fff" },
      },
      {
        name: "union string",
        validator: z.union([z.string(), z.strictObject({ color: z.string() })]),
        value: "hello",
      },
      {
        name: "union object",
        validator: z.union([z.string(), z.strictObject({ color: z.string() })]),
        value: { color: "#fff" },
      },
    ])("should accept a registered $name value", ({ validator, value }) => {
      expect(validatePluginValue(value, validator)).toEqual({ ok: true, issues: [] });
    });

    it.each([
      { name: "string", validator: z.string(), value: 42, path: [] },
      {
        name: "wrapped string",
        validator: z.string(),
        value: { plugin: "text", value: "hello" },
        path: [],
      },
      { name: "array item", validator: z.array(z.string()), value: [42], path: [0] },
      {
        name: "object payload",
        validator: z.strictObject({ color: z.string() }),
        value: { color: 42 },
        path: ["color"],
      },
      {
        name: "extra object key",
        validator: z.strictObject({ color: z.string() }),
        value: { color: "#fff", extra: true },
        path: [],
      },
      {
        name: "undeclared plugin property",
        validator: z.strictObject({ color: z.string() }),
        value: { plugin: "p", color: "#fff" },
        path: [],
      },
      {
        name: "declared plugin property",
        validator: z.strictObject({ plugin: z.literal("p"), v: z.string() }),
        value: { plugin: "wrong", v: "x" },
        path: ["plugin"],
      },
      {
        name: "missing plugin property",
        validator: z.strictObject({ plugin: z.literal("p"), v: z.string() }),
        value: { v: "x" },
        path: ["plugin"],
      },
      {
        name: "_uid metadata",
        validator: z.strictObject({ color: z.string() }),
        value: { _uid: 42, color: "#fff" },
        path: ["_uid"],
      },
    ])("should reject invalid registered $name", ({ validator, value, path }) => {
      const result = validatePluginValue(value, validator);
      expect(result.ok).toBe(false);
      expect(result.issues).toEqual([
        expect.objectContaining({ code: "invalid_value", path: ["content", "accent", ...path] }),
      ]);
    });

    it.each([
      { value: "hello" },
      { value: 0 },
      { value: false },
      { value: ["one"] },
      { value: { color: "#fff" } },
      { value: { plugin: 42, color: "#fff" } },
    ])("should accept $value with an unrestricted Standard Schema placeholder", ({ value }) => {
      const placeholder: StandardSchemaV1 = {
        "~standard": {
          version: 1,
          vendor: "storyblok-placeholder",
          validate: (value) => ({ value }),
        },
      };
      expect(validatePluginValue(value, placeholder)).toEqual({ ok: true, issues: [] });
    });

    it.each([undefined, null, ""])(
      "should preserve an optional unset plugin value: %j",
      (value) => {
        expect(validatePluginValue(value, z.string())).toEqual({ ok: true, issues: [] });
      },
    );

    it.each([
      { value: undefined, validator: z.string() },
      { value: null, validator: z.string() },
      { value: "", validator: z.string() },
      { value: "   ", validator: z.string() },
      { value: false, validator: z.boolean() },
      { value: [], validator: z.array(z.string()) },
      { value: {}, validator: z.looseObject({}) },
    ])("should reject a required blank plugin value: $value", ({ value, validator }) => {
      const requiredPage = defineBlock({
        name: "page",
        is_root: true,
        fields: [
          defineField("text", { type: "custom", field_type: "text-plugin", required: true }),
        ],
      });
      const result = validateStory(
        { content: { component: "page", text: value } },
        {
          blocks: { requiredPage },
          fieldPlugins: {
            text: defineFieldPlugin({ fieldType: "text-plugin", value: validator }),
          },
        },
      );
      expect(result.ok).toBe(false);
      expect(result.issues).toEqual([
        expect.objectContaining({ code: "missing_required_field", path: ["content", "text"] }),
      ]);
    });

    it("accepts a registered plugin value that matches its validator", () => {
      const result = validateStory(
        {
          content: {
            component: "page",
            headline: "Hi",
            accent: { plugin: "official-colorpicker", _uid: "abc-123", color: "#fff" },
          },
        },
        pluginSchema,
      );
      expect(result.ok).toBe(true);
      expect(result.issues).toEqual([]);
    });

    it("errors on a registered plugin value with the wrong inner type", () => {
      const result = validateStory(
        {
          content: {
            component: "page",
            headline: "Hi",
            accent: { plugin: "official-colorpicker", _uid: "abc-123", color: 12345 },
          },
        },
        pluginSchema,
      );
      expect(result.ok).toBe(false);
      const colorIssue = result.issues.find((i) => i.code === "invalid_value");
      expect(colorIssue?.path).toEqual(["content", "accent", "color"]);
    });

    it.each([
      { accent: "hello" },
      { accent: 4 },
      { accent: ["one"] },
      { accent: { color: "#fff" } },
      { accent: { plugin: "unregistered-plugin", _uid: "abc-123", color: 12345 } },
    ])("should accept any value for an unregistered plugin: $accent", ({ accent }) => {
      const result = validateStory(
        { content: { component: "page", headline: "Hi", accent } },
        { blocks: { page: pageWithPlugin } },
      );
      expect(result).toEqual({ ok: true, issues: [] });
    });

    it("should still reject a blank value for a required unregistered plugin", () => {
      const requiredPage = defineBlock({
        name: "page",
        is_root: true,
        fields: [
          defineField("accent", { type: "custom", field_type: "unregistered", required: true }),
        ],
      });
      const result = validateStory(
        { content: { component: "page", accent: [] } },
        { blocks: { requiredPage } },
      );
      expect(codesFor(result)).toEqual(["missing_required_field"]);
    });

    it("accepts a non-UUID _uid string (envelope relaxation)", () => {
      const result = validateStory(
        {
          content: {
            component: "page",
            headline: "Hi",
            accent: { plugin: "official-colorpicker", _uid: "not-a-uuid", color: "#fff" },
          },
        },
        pluginSchema,
      );
      expect(result.ok).toBe(true);
      expect(result.issues).toEqual([]);
    });

    it.each(["#fff", ""])("should accept the official color field value with color %j", (color) => {
      expect(
        validatePluginValue(
          { plugin: "official-colorpicker", _uid: "legacy-id", color },
          storyblokColorField.value,
        ),
      ).toEqual({ ok: true, issues: [] });
    });

    it.each([undefined, null, "storyblok-colorpicker", 42])(
      "should reject an invalid official color field plugin discriminator: %j",
      (plugin) => {
        const result = validatePluginValue({ plugin, color: "#fff" }, storyblokColorField.value);
        expect(result.ok).toBe(false);
        expect(result.issues).toEqual([
          expect.objectContaining({ code: "invalid_value", path: ["content", "accent", "plugin"] }),
        ]);
      },
    );

    it("reports the `color` sub-path for the shipped storyblokColorField plugin", () => {
      const result = validateStory(
        {
          content: {
            component: "page",
            headline: "Hi",
            accent: { plugin: "official-colorpicker", _uid: "abc-123", color: 123 },
          },
        },
        { blocks: { page: pageWithPlugin }, fieldPlugins: { storyblokColorField } },
      );
      expect(result.ok).toBe(false);
      const colorIssue = result.issues.find((i) => i.code === "invalid_value");
      expect(colorIssue?.path).toEqual(["content", "accent", "color"]);
    });

    it.each([
      { accent: "hello" },
      { accent: ["one"] },
      { accent: { plugin: "official-colorpicker", _uid: "abc-123", color: "x" } },
    ])("should reject an async plugin validator for $accent", ({ accent }) => {
      const asyncValue: StandardSchemaV1<{ color: string }> = {
        "~standard": {
          version: 1,
          vendor: "test",
          validate: () => Promise.resolve({ value: { color: "x" } }),
        },
      };
      const asyncPlugin = defineFieldPlugin({
        fieldType: "storyblok-colorpicker",
        value: asyncValue,
      });
      const result = validateStory(
        {
          content: {
            component: "page",
            headline: "Hi",
            accent,
          },
        },
        { blocks: { page: pageWithPlugin }, fieldPlugins: { asyncPlugin } },
      );
      expect(result.ok).toBe(false);
      expect(codesFor(result)).toContain("async_validator_unsupported");
    });

    it("should report a plugin issue whose path holds a symbol key", () => {
      const symbolKey = Symbol("color");
      const symbolPathValue: StandardSchemaV1<{ color: string }> = {
        "~standard": {
          version: 1,
          vendor: "test",
          validate: () => ({
            issues: [{ message: "Bad color", path: [symbolKey, { key: symbolKey }] }],
          }),
        },
      };
      const symbolPathPlugin = defineFieldPlugin({
        fieldType: "storyblok-colorpicker",
        value: symbolPathValue,
      });
      const result = validateStory(
        {
          content: {
            component: "page",
            headline: "Hi",
            accent: { plugin: "storyblok-colorpicker", _uid: "abc-123", color: "x" },
          },
        },
        { blocks: { page: pageWithPlugin }, fieldPlugins: { symbolPathPlugin } },
      );
      const pluginIssue = result.issues.find((i) => i.code === "invalid_value");
      expect(pluginIssue?.path).toEqual(["content", "accent", "Symbol(color)", "Symbol(color)"]);
    });
  });
});

const linkedPage = defineBlock({
  name: "linked-page",
  is_root: true,
  fields: [defineField("cta", { type: "multilink" })],
});
const linkedSchema = { blocks: { linkedPage } };
const multilinkBase = {
  fieldtype: "multilink",
  id: "",
  url: "",
  cached_url: "",
};
const validateMultilink = (cta: unknown) =>
  validateStory(
    {
      content: { component: "linked-page", cta },
    },
    linkedSchema,
  );

describe("validateStory — multilink values", () => {
  it("accepts every raw editor multilink variant", () => {
    const variants = [
      { ...multilinkBase, linktype: "story", anchor: "features", rel: "bookmark" },
      { ...multilinkBase, linktype: "url", url: "https://example.com", title: "Example" },
      { ...multilinkBase, linktype: "email", email: "hello@example.com" },
      { ...multilinkBase, linktype: "asset", id: "asset-id" },
    ];

    for (const variant of variants) {
      expect(validateMultilink(variant).ok).toBe(true);
    }
  });

  it.each([
    ["nullable target", { ...multilinkBase, linktype: "asset", target: null }],
    ["non-string URL attribute", { ...multilinkBase, linktype: "url", rel: 42 }],
    ["non-string custom story attribute", { ...multilinkBase, linktype: "story", analytics: 42 }],
  ])("rejects %s", (_label, value) => {
    const result = validateMultilink(value);

    expect(result.ok).toBe(false);
    expect(codesFor(result)).toContain("invalid_value");
  });

  // This case used to be asserted as a rejection, but the editor produces it:
  // the anchor modal emits `anchor.value || null`, so clearing an existing
  // anchor stores `anchor: null`. Rejecting it flagged ordinary edited content.
  it("accepts a story anchor cleared to null", () => {
    const result = validateMultilink({ ...multilinkBase, linktype: "story", anchor: null });

    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
  });
});

const asset = () => ({ fieldtype: "asset" as const, id: null, alt: null, filename: "" });

const constrained = defineBlock({
  name: "constrained",
  is_root: true,
  fields: [
    defineField("rating", { type: "number", min_value: 1, max_value: 5 }),
    defineField("title", { type: "text", max_length: 5, minlength: 2 }),
    defineField("tags", { type: "options", min_options: "1", max_options: "2" }),
    defineField("gallery", { type: "multiasset", minimum_entries: 1, maximum_entries: 2 }),
    defineField("items", { type: "bloks", allow: [teaser], minimum: 1, maximum: 2 }),
  ],
});
const cSchema = { blocks: { constrained, teaser } };

const validContent = {
  component: "constrained",
  rating: "3",
  title: "hey",
  tags: ["a"],
  gallery: [asset()],
  items: [{ component: "teaser", text: "hi" }],
};

const validate = (overrides: Record<string, unknown>) =>
  validateStory({ content: { ...validContent, ...overrides } }, cSchema);

describe("validateStory — constraints", () => {
  it("passes when every value is within its constraints", () => {
    expect(validate({}).ok).toBe(true);
  });

  it("errors when a number is below min_value or above max_value", () => {
    expect(validate({ rating: "0" }).issues.some((i) => i.code === "constraint_violation")).toBe(
      true,
    );
    expect(validate({ rating: "6" }).issues.some((i) => i.code === "constraint_violation")).toBe(
      true,
    );
    expect(validate({ rating: "5" }).ok).toBe(true);
  });

  it("errors when a number has more decimal places than decimals allows", () => {
    const block = defineBlock({
      name: "priced",
      is_root: true,
      fields: [defineField("price", { type: "number", decimals: 2 })],
    });
    const s = { blocks: { priced: block } };
    expect(
      validateStory({ content: { component: "priced", price: "9.999" } }, s).issues.some(
        (i) => i.code === "constraint_violation",
      ),
    ).toBe(true);
    expect(validateStory({ content: { component: "priced", price: "9.99" } }, s).ok).toBe(true);
    expect(validateStory({ content: { component: "priced", price: "10" } }, s).ok).toBe(true);
  });

  it("errors when a number is not a multiple of steps", () => {
    const block = defineBlock({
      name: "stepped",
      is_root: true,
      fields: [defineField("amount", { type: "number", steps: 0.5, min_value: 1 })],
    });
    const s = { blocks: { stepped: block } };
    expect(
      validateStory({ content: { component: "stepped", amount: "2.3" } }, s).issues.some(
        (i) => i.code === "constraint_violation",
      ),
    ).toBe(true);
    // 1, 1.5, 2 are on-step (offset from min_value 1); float artifacts tolerated.
    expect(validateStory({ content: { component: "stepped", amount: "2.5" } }, s).ok).toBe(true);
    expect(validateStory({ content: { component: "stepped", amount: "2" } }, s).ok).toBe(true);
  });

  it("errors when text exceeds max_length or is below minlength", () => {
    expect(
      validate({ title: "toolong" }).issues.some((i) => i.code === "constraint_violation"),
    ).toBe(true);
    expect(validate({ title: "a" }).issues.some((i) => i.code === "constraint_violation")).toBe(
      true,
    );
  });

  it("errors when options count is outside min_options/max_options", () => {
    expect(validate({ tags: [] }).issues.some((i) => i.code === "constraint_violation")).toBe(true);
    expect(
      validate({ tags: ["a", "b", "c"] }).issues.some((i) => i.code === "constraint_violation"),
    ).toBe(true);
  });

  it("should enforce min_options/max_options stored as numbers", () => {
    const numeric = defineBlock({
      name: "numeric",
      is_root: true,
      fields: [defineField("tags", { type: "options", min_options: 1, max_options: 2 })],
    });
    const run = (tags: string[]) =>
      validateStory({ content: { component: "numeric", tags } }, { blocks: { numeric } });

    expect(run(["a"]).ok).toBe(true);
    expect(run([]).issues.some((i) => i.code === "constraint_violation")).toBe(true);
    expect(run(["a", "b", "c"]).issues.some((i) => i.code === "constraint_violation")).toBe(true);
  });

  it("errors when multiasset count is outside minimum_entries/maximum_entries", () => {
    expect(validate({ gallery: [] }).issues.some((i) => i.code === "constraint_violation")).toBe(
      true,
    );
    expect(
      validate({ gallery: [asset(), asset(), asset()] }).issues.some(
        (i) => i.code === "constraint_violation",
      ),
    ).toBe(true);
  });

  it("errors when bloks count is outside minimum/maximum", () => {
    expect(validate({ items: [] }).issues.some((i) => i.code === "constraint_violation")).toBe(
      true,
    );
    expect(
      validate({
        items: [
          { component: "teaser", text: "1" },
          { component: "teaser", text: "2" },
          { component: "teaser", text: "3" },
        ],
      }).issues.some((i) => i.code === "constraint_violation"),
    ).toBe(true);
  });

  it("errors when a blok component is not in the field allow list", () => {
    const result = validate({ items: [{ component: "constrained", rating: "3" }] });
    const disallowed = result.issues.find((i) => i.code === "disallowed_component");
    expect(disallowed).toBeDefined();
    expect(disallowed?.path).toEqual(["content", "items", 0, "component"]);
  });

  // A component missing from the schema is one mistake, not two: reporting both
  // `unknown_component` and `disallowed_component` double-counted it and buried
  // the real cause.
  it("reports only unknown_component for a component the schema does not define", () => {
    const result = validate({ items: [{ component: "nope" }] });
    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toContain("unknown_component");
    expect(codes).not.toContain("disallowed_component");
  });
});

describe("validateStory — number wire format", () => {
  const priced = defineBlock({
    name: "priced",
    is_root: true,
    fields: [defineField("price", { type: "number", decimals: 2 })],
  });
  const s = { blocks: { priced } };
  const check = (price: unknown) => validateStory({ content: { component: "priced", price } }, s);

  // The Management API stores number fields as strings and rejects JSON numbers
  // with "must be a string with numbers and allow '-' and '.'".
  it("accepts the numeric string the API requires", () => {
    expect(check("7").ok).toBe(true);
    expect(check("-7").ok).toBe(true);
    expect(check("0.5").ok).toBe(true);
    expect(check(".5").ok).toBe(true);
  });

  it("rejects a JSON number, which the API refuses to store", () => {
    expect(check(7).issues.some((i) => i.code === "invalid_value")).toBe(true);
  });

  // `Expected string, received number.` reads like a validator bug on a field
  // that looks numeric; the message has to name the wire format.
  it("explains that the wire form of a number field is a string", () => {
    expect(check(7).issues[0].message).toBe(
      "Expected a numeric string (number fields are stored as strings), received number.",
    );
  });

  it("rejects strings that are not numeric", () => {
    expect(check("abc").ok).toBe(false);
    expect(check("12a3").ok).toBe(false);
    expect(check("12.3.4").ok).toBe(false);
  });

  it("accepts an empty string, which is how an unset number field is stored", () => {
    expect(check("").ok).toBe(true);
  });

  it("counts decimal places off the source string, preserving trailing zeros", () => {
    expect(check("9.99").ok).toBe(true);
    expect(check("9.990").issues.some((i) => i.code === "constraint_violation")).toBe(true);
  });
});

describe("validateStory — tag allow entries", () => {
  const hero = defineBlock({
    name: "hero",
    tags: ["Marketing"],
    fields: [defineField("title", { type: "text" })],
  });
  const teaserBlock = defineBlock({
    name: "teaser",
    fields: [defineField("text", { type: "text" })],
  });
  const pageWithTagAllow = defineBlock({
    name: "page",
    is_root: true,
    fields: [defineField("body", { type: "bloks", allow: [{ tag: "Marketing" }] })],
  });
  const tagSchema = { blocks: { page: pageWithTagAllow, hero, teaser: teaserBlock } };

  it("allows components declaring an allowed tag", () => {
    const result = validateStory(
      { content: { component: "page", body: [{ component: "hero", title: "Hi" }] } },
      tagSchema,
    );
    expect(result.issues.find((i) => i.code === "disallowed_component")).toBeUndefined();
    expect(result.ok).toBe(true);
  });

  it("rejects components that do not declare the allowed tag", () => {
    const result = validateStory(
      { content: { component: "page", body: [{ component: "teaser", text: "hi" }] } },
      tagSchema,
    );
    const disallowed = result.issues.find((i) => i.code === "disallowed_component");
    expect(disallowed?.message).toBe(
      'Component "teaser" is not allowed in field "body"; allowed: tag:Marketing.',
    );
    expect(disallowed?.message).not.toContain("[object Object]");
  });

  it("rejects components declaring a denied tag", () => {
    const legacy = defineBlock({
      name: "old_banner",
      tags: ["Legacy"],
      fields: [defineField("text", { type: "text" })],
    });
    const page = defineBlock({
      name: "page",
      is_root: true,
      fields: [defineField("body", { type: "bloks", deny: [{ tag: "Legacy" }] })],
    });

    const result = validateStory(
      { content: { component: "page", body: [{ component: "old_banner", text: "hi" }] } },
      { blocks: { page, old_banner: legacy } },
    );

    const denied = result.issues.find((i) => i.code === "disallowed_component");
    expect(denied?.message).toBe(
      'Component "old_banner" is denied in field "body"; denied: tag:Legacy.',
    );
  });
});

describe("validateStory — folder allow entries", () => {
  const layout = defineFolder({ name: "Layout" });
  const heros = defineFolder({ name: "Heros", parent: layout });
  const hero = defineBlock({
    name: "hero",
    folder: heros,
    fields: [defineField("title", { type: "text" })],
  });
  const teaserBlock = defineBlock({
    name: "teaser",
    fields: [defineField("text", { type: "text" })],
  });
  const pageWithFolderAllow = defineBlock({
    name: "page",
    is_root: true,
    fields: [defineField("body", { type: "bloks", allow: [layout] })],
  });
  const folderSchema = { blocks: { page: pageWithFolderAllow, hero, teaser: teaserBlock } };

  it("allows components whose block folder is inside an allowed folder", () => {
    const result = validateStory(
      {
        content: {
          component: "page",
          body: [{ component: "hero", title: "Hi" }],
        },
      },
      folderSchema,
    );
    expect(result.issues.find((i) => i.code === "disallowed_component")).toBeUndefined();
    expect(result.ok).toBe(true);
  });

  it("rejects components outside the allowed folder", () => {
    const result = validateStory(
      {
        content: {
          component: "page",
          body: [{ component: "teaser", text: "hi" }],
        },
      },
      folderSchema,
    );
    const disallowed = result.issues.find((i) => i.code === "disallowed_component");
    expect(disallowed).toBeDefined();
    expect(disallowed?.message).toBe(
      'Component "teaser" is not allowed in field "body"; allowed: folder:Layout.',
    );
    expect(disallowed?.message).not.toContain("[object Object]");
  });

  it("matches folder paths in slug space, so casing/separator drift between a ref and a string shorthand still allows the block", () => {
    // `driftHero` writes its folder as a lower-cased, dash-separated string; the
    // allow ref resolves to the display path `My Layout/Heros`. The CLI/editor
    // group both under the same component group, so the validator must too.
    const myLayout = defineFolder({ name: "My Layout" });
    const myHeros = defineFolder({ name: "Heros", parent: myLayout });
    const driftHero = defineBlock({
      name: "drift_hero",
      folder: "my-layout/heros",
      fields: [defineField("title", { type: "text" })],
    });
    const pageDrift = defineBlock({
      name: "page",
      is_root: true,
      fields: [defineField("body", { type: "bloks", allow: [myHeros] })],
    });
    const result = validateStory(
      {
        content: {
          component: "page",
          body: [{ component: "drift_hero", title: "Hi" }],
        },
      },
      { blocks: { page: pageDrift, drift_hero: driftHero } },
    );
    expect(result.issues.find((i) => i.code === "disallowed_component")).toBeUndefined();
    expect(result.ok).toBe(true);
  });
});

describe("validateStory — richtext allow entries", () => {
  // `mapFieldToWire` pushes folder/name `allow` on a richtext field as a real
  // editor/API restriction, so `validateStory` must enforce it for bloks
  // embedded in richtext, not only top-level `bloks` fields.
  const layout = defineFolder({ name: "Layout" });
  const hero = defineBlock({
    name: "hero",
    folder: layout,
    fields: [defineField("title", { type: "text" })],
  });
  const teaserBlock = defineBlock({
    name: "teaser",
    fields: [defineField("text", { type: "text" })],
  });
  const page = defineBlock({
    name: "page",
    is_root: true,
    fields: [defineField("body", { type: "richtext", allow: [layout] })],
  });
  const schema = { blocks: { page, hero, teaser: teaserBlock } };

  /** Wraps embedded bloks in a minimal richtext `doc` with one `blok` node. */
  function richtextWith(bloks: unknown[]): unknown {
    return { type: "doc", content: [{ type: "blok", attrs: { id: "x", body: bloks } }] };
  }

  it("allows an embedded blok whose folder is inside an allowed folder", () => {
    const result = validateStory(
      {
        content: {
          component: "page",
          body: richtextWith([{ _uid: "uid-1", component: "hero", title: "Hi" }]),
        },
      },
      schema,
    );
    expect(result.issues.find((i) => i.code === "disallowed_component")).toBeUndefined();
    expect(result.ok).toBe(true);
  });

  it("rejects an embedded blok outside the allowed folder", () => {
    const result = validateStory(
      {
        content: {
          component: "page",
          body: richtextWith([{ _uid: "uid-1", component: "teaser", text: "hi" }]),
        },
      },
      schema,
    );
    const disallowed = result.issues.find((i) => i.code === "disallowed_component");
    expect(disallowed).toBeDefined();
    expect(disallowed?.path).toEqual([
      "content",
      "body",
      "content",
      0,
      "attrs",
      "body",
      0,
      "component",
    ]);
    expect(disallowed?.message).toBe(
      'Component "teaser" is not allowed in field "body"; allowed: folder:Layout.',
    );
  });
});

// Removing or renaming an option in the schema is exactly the change that
// orphans existing content, so a stored value outside the declared list must be
// reported rather than passing as "some string".
describe("validateStory — declared options", () => {
  const article = defineBlock({
    name: "article",
    is_root: true,
    fields: [
      defineField("tier", {
        type: "option",
        options: [
          { name: "Gold", value: "gold" },
          { name: "Silver", value: "silver" },
        ],
      }),
      defineField("tags", {
        type: "options",
        options: [
          { name: "A", value: "a" },
          { name: "B", value: "b" },
        ],
      }),
    ],
  });
  const s = { blocks: { article } };
  const check = (content: Record<string, unknown>) =>
    validateStory({ content: { component: "article", ...content } }, s);

  it("accepts a declared option value", () => {
    expect(check({ tier: "gold", tags: ["a", "b"] }).ok).toBe(true);
  });

  it("rejects an option value that is not declared", () => {
    const issue = check({ tier: "bronze" }).issues.find((i) => i.code === "unknown_option");
    expect(issue?.path).toEqual(["content", "tier"]);
    expect(issue?.message).toBe(
      'Value "bronze" is not one of the options declared for field "tier": "gold", "silver".',
    );
  });

  it("rejects an undeclared entry of a multi-option value and points at its index", () => {
    const issue = check({ tags: ["a", "zz"] }).issues.find((i) => i.code === "unknown_option");
    expect(issue?.path).toEqual(["content", "tags", 1]);
  });

  it("accepts an empty string, which is how an unset option field is stored", () => {
    expect(check({ tier: "" }).ok).toBe(true);
  });

  it("skips fields whose options are resolved in the space", () => {
    // A datasource-backed field carries no entries in the schema (entries are
    // content), so its accepted values are not knowable offline.
    const themed = defineBlock({
      name: "themed",
      is_root: true,
      fields: [defineField("theme", { type: "option", source: "internal", datasource: "colors" })],
    });
    const result = validateStory(
      { content: { component: "themed", theme: "anything" } },
      { blocks: { themed } },
    );
    expect(result.ok).toBe(true);
  });

  it("checks a field whose source is `self` against its own options", () => {
    const aligned = defineBlock({
      name: "aligned",
      is_root: true,
      fields: [
        defineField("align", {
          type: "option",
          source: "self",
          options: [{ name: "Left", value: "left" }],
        }),
      ],
    });
    const result = validateStory(
      { content: { component: "aligned", align: "right" } },
      { blocks: { aligned } },
    );
    expect(result.issues.map((issue) => issue.code)).toEqual(["unknown_option"]);
  });

  it("skips a remote-sourced field even when it declares options", () => {
    const linked = defineBlock({
      name: "linked",
      is_root: true,
      fields: [
        defineField("page", {
          type: "option",
          source: "external",
          options: [{ name: "Home", value: "home" }],
        }),
      ],
    });
    expect(
      validateStory({ content: { component: "linked", page: "about" } }, { blocks: { linked } }).ok,
    ).toBe(true);
  });

  it("skips a field that declares no options", () => {
    const free = defineBlock({
      name: "free",
      is_root: true,
      fields: [defineField("tier", { type: "option" })],
    });
    expect(
      validateStory({ content: { component: "free", tier: "whatever" } }, { blocks: { free } }).ok,
    ).toBe(true);
  });
});

// Zod reports a bare `Invalid input` for a failed union, which told the user
// nothing about what a valid multilink/asset/richtext value looks like.
describe("validateStory — value messages", () => {
  const linked = defineBlock({
    name: "linked",
    is_root: true,
    fields: [
      defineField("link", { type: "multilink" }),
      defineField("cover", { type: "asset" }),
      defineField("body", { type: "richtext" }),
    ],
  });
  const s = { blocks: { linked } };
  const messageFor = (content: Record<string, unknown>) =>
    validateStory({ content: { component: "linked", ...content } }, s).issues[0]?.message;

  it("describes the accepted shape when a multilink union fails", () => {
    expect(messageFor({ link: { linktype: "nonsense" } })).toBe(
      'Expected a link object: { fieldtype: "multilink", linktype: "story" | "url" | "email" | "asset", id, url, cached_url }.',
    );
  });

  it("describes the accepted shape when an asset value is not an object", () => {
    expect(messageFor({ cover: "https://a.storyblok.com/f/1/x.png" })).toBe(
      'Expected an asset object: { fieldtype: "asset", id, alt, filename }.',
    );
  });

  it("describes the accepted shape when a richtext value is not a document", () => {
    expect(messageFor({ body: "plain text" })).toBe(
      'Expected a richtext document: { type: "doc", content: [...] }.',
    );
  });

  it("keeps the validator message for a failure inside the value, which names the key", () => {
    const message = messageFor({ cover: { fieldtype: "asset", id: 1, alt: null } });
    expect(message).toContain("expected string");
    expect(message?.endsWith(".")).toBe(true);
  });
});

// Regression: table content authored before `_uid`/`component` were introduced
// carries only `value`, and the API still serves it. Requiring those keys made
// every legacy table report three errors naming keys the author never wrote.
describe("validateStory — legacy table content", () => {
  const spec = defineBlock({
    name: "spec",
    is_root: true,
    fields: [defineField("data", { type: "table" })],
  });
  const s = { blocks: { spec } };
  const validate = (data: unknown) => validateStory({ content: { component: "spec", data } }, s);

  it("accepts a table whose cells carry only a value", () => {
    const result = validate({
      thead: [{ value: "Header" }],
      tbody: [{ body: [{ value: "Cell" }] }],
    });
    expect(result.issues).toEqual([]);
  });

  it("accepts a table carrying the component keys", () => {
    const result = validate({
      fieldtype: "table",
      thead: [{ _uid: "a", component: "_table_head", value: "Header" }],
      tbody: [
        {
          _uid: "b",
          component: "_table_row",
          body: [{ _uid: "c", component: "_table_col", value: "Cell" }],
        },
      ],
    });
    expect(result.issues).toEqual([]);
  });

  it("still rejects a component key naming the wrong type", () => {
    const result = validate({
      thead: [{ component: "_table_row", value: "Header" }],
      tbody: [],
    });
    expect(result.ok).toBe(false);
  });

  it("still rejects a table missing thead or tbody", () => {
    expect(validate({ thead: [] }).ok).toBe(false);
  });
});

// Field-level translations are stored as `<field>__i18n__<locale>` siblings of
// the default value. Treating them as separate keys made every translated field
// warn as unknown *and* left its value unchecked, so a wrong type in any locale
// but the default passed silently.
describe("validateStory — field-level translations", () => {
  const page = defineBlock({
    name: "page",
    is_root: true,
    fields: [
      defineField("headline", { type: "text", required: true }),
      defineField("cover", { type: "asset" }),
      defineField("body", { type: "bloks", allow: [teaser] }),
    ],
  });
  const s = { blocks: { page, teaser } };

  it("accepts a translated value without reporting it as an unknown field", () => {
    const result = validateStory(
      {
        content: { component: "page", headline: "Hello", headline__i18n__de: "Hallo" },
      },
      s,
    );
    expect(result.issues).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("validates a translated value against its field definition", () => {
    const result = validateStory(
      {
        content: { component: "page", headline: "Hello", headline__i18n__de: 12345 },
      },
      s,
    );
    expect(result.ok).toBe(false);
    const issue = result.issues.find((i) => i.code === "invalid_value");
    expect(issue?.path).toEqual(["content", "headline__i18n__de"]);
    expect(issue?.message).toBe("Expected string, received number.");
  });

  it("recurses into bloks nested under a translated field", () => {
    const result = validateStory(
      {
        content: {
          component: "page",
          headline: "Hello",
          body__i18n__de: [{ _uid: "uid-1", component: "ghost" }],
        },
      },
      s,
    );
    expect(codesFor(result)).toContain("unknown_component");
    expect(result.issues[0]?.path).toEqual(["content", "body__i18n__de", 0, "component"]);
  });

  it("reports every locale of a field independently", () => {
    const result = validateStory(
      {
        content: {
          component: "page",
          headline: "Hello",
          headline__i18n__de: 1,
          headline__i18n__fr: 2,
        },
      },
      s,
    );
    expect(result.issues.map((i) => i.path)).toEqual([
      ["content", "headline__i18n__de"],
      ["content", "headline__i18n__fr"],
    ]);
  });

  it("keeps required scoped to the default value, so an untranslated locale is not a missing value", () => {
    // Only `de` is translated. `fr` being absent is normal content, not drift.
    const result = validateStory(
      {
        content: { component: "page", headline: "Hello", headline__i18n__de: "Hallo" },
      },
      s,
    );
    expect(codesFor(result)).not.toContain("missing_required_field");
  });

  it("still reports a required field left unset even when a locale carries a value", () => {
    const result = validateStory(
      {
        content: { component: "page", headline: "", headline__i18n__de: "Hallo" },
      },
      s,
    );
    expect(codesFor(result)).toContain("missing_required_field");
  });

  it("warns on a translated key whose base field the block does not define", () => {
    const result = validateStory(
      {
        content: { component: "page", headline: "Hello", ghost__i18n__de: "x" },
      },
      s,
    );
    const issue = result.issues.find((i) => i.code === "unknown_field");
    expect(issue?.severity).toBe("warning");
    expect(issue?.message).toBe('Unknown field "ghost__i18n__de" on component "page".');
  });
});

// A validator that fails on a union deep inside a value reports a bare
// `Invalid input`, which names nothing. When a more specific issue already
// covers the same value, the vague one is noise.
// One representation of "no value" should read the same on every field type.
// `''` used to pass for `number` and `datetime`, whose unset wire form it is, and
// fail as a type error for `boolean`, `asset`, and `multilink`.
describe("validateStory — the empty string counts as unset", () => {
  const every = defineBlock({
    name: "every",
    is_root: true,
    fields: [
      defineField("num", { type: "number" }),
      defineField("when", { type: "datetime" }),
      defineField("flag", { type: "boolean" }),
      defineField("cover", { type: "asset" }),
      defineField("link", { type: "multilink" }),
      defineField("body", { type: "richtext" }),
    ],
  });
  const s = { blocks: { every } };

  it.each(["num", "when", "flag", "cover", "link", "body"])(
    'accepts an optional %s left as ""',
    (name) => {
      const result = validateStory({ content: { component: "every", [name]: "" } }, s);
      expect(result.issues).toEqual([]);
      expect(result.ok).toBe(true);
    },
  );

  it('still reports a required field left as ""', () => {
    const required = defineBlock({
      name: "required",
      is_root: true,
      fields: [defineField("cover", { type: "asset", required: true })],
    });
    const result = validateStory(
      { content: { component: "required", cover: "" } },
      { blocks: { required } },
    );
    expect(codesFor(result)).toEqual(["missing_required_field"]);
  });

  it("still validates a non-empty value of the same field", () => {
    const result = validateStory({ content: { component: "every", flag: "yes" } }, s);
    expect(codesFor(result)).toEqual(["invalid_value"]);
  });
});

// A number field stores its value as a string, so a JSON number is drift worth
// surfacing. It is not a broken value, though: the backend neither coerces nor
// rejects it, so API-authored and migrated content carries it and still reads.
describe("validateStory — a JSON number in a number field", () => {
  const counted = defineBlock({
    name: "counted",
    is_root: true,
    fields: [defineField("count", { type: "number" })],
  });
  const s = { blocks: { counted } };

  it("warns rather than errors, and keeps the run ok", () => {
    const result = validateStory({ content: { component: "counted", count: 42 } }, s);
    expect(result.ok).toBe(true);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]).toMatchObject({ severity: "warning", code: "invalid_value" });
    expect(result.issues[0]?.message).toBe(
      "Expected a numeric string (number fields are stored as strings), received number.",
    );
  });

  it("still errors on a string that is not numeric", () => {
    const result = validateStory({ content: { component: "counted", count: "abc" } }, s);
    expect(result.ok).toBe(false);
  });
});

// An empty object fails several keys of one value at once, and the keys that
// carry no message of their own are pure noise next to the ones that do.
describe("validateStory — an empty object in an object-shaped field", () => {
  const shaped = defineBlock({
    name: "shaped",
    is_root: true,
    fields: [defineField("cover", { type: "asset" })],
  });
  const s = { blocks: { shaped } };

  it("reports only the keys that name what is wrong", () => {
    const result = validateStory({ content: { component: "shaped", cover: {} } }, s);

    expect(result.ok).toBe(false);
    for (const issue of result.issues) {
      expect(issue.message).not.toBe("Invalid input.");
      expect(issue.message).not.toBe("Value does not match any shape this field accepts.");
    }
    expect(result.issues.map((i) => i.path)).toEqual([
      ["content", "cover", "fieldtype"],
      ["content", "cover", "id"],
      ["content", "cover", "alt"],
      ["content", "cover", "filename"],
    ]);
  });
});

describe("validateStory — subsumed issues", () => {
  const page = defineBlock({
    name: "page",
    is_root: true,
    fields: [defineField("body", { type: "richtext" })],
  });
  const s = { blocks: { page, teaser } };

  it("drops the bare union message when a deeper issue explains the same node", () => {
    // `attrs.id` is missing, so the node fails the richtext union; the blok walk
    // separately finds the unknown component underneath it.
    const result = validateStory(
      {
        content: {
          component: "page",
          body: {
            type: "doc",
            content: [{ type: "blok", attrs: { body: [{ _uid: "u", component: "ghost" }] } }],
          },
        },
      },
      s,
    );
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.code).toBe("unknown_component");
    expect(result.issues[0]?.path).toEqual([
      "content",
      "body",
      "content",
      0,
      "attrs",
      "body",
      0,
      "component",
    ]);
  });

  it("keeps the vague message when nothing deeper explains it", () => {
    // Same malformed node, but the embedded blok itself is valid, so the vague
    // issue is the only signal the node is wrong. It says so in words a reader can
    // act on rather than passing Zod's bare `Invalid input` through, and it stays
    // at the node's own path: the field's expected shape describes a whole
    // richtext document, not one node inside it.
    const result = validateStory(
      {
        content: {
          component: "page",
          body: {
            type: "doc",
            content: [
              { type: "blok", attrs: { body: [{ _uid: "u", component: "teaser", text: "hi" }] } },
            ],
          },
        },
      },
      s,
    );
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toBe("Value does not match any shape this field accepts.");
    expect(result.issues[0]?.path).toEqual(["content", "body", "content", 0]);
  });

  it("does not let an issue on a sibling node suppress an unrelated vague issue", () => {
    // Two malformed nodes in one richtext field. The second names its problem;
    // the first has only the vague union failure to go on. Suppressing the first
    // because the second is explained would hide a whole broken node, so both
    // are reported.
    const result = validateStory(
      {
        content: {
          component: "page",
          body: {
            type: "doc",
            content: [
              { type: "blok", attrs: { body: [{ _uid: "u1", component: "teaser", text: "hi" }] } },
              { type: "blok", attrs: { body: [{ _uid: "u2", component: "ghost" }] } },
            ],
          },
        },
      },
      s,
    );
    expect(result.issues.map((i) => i.path)).toEqual([
      ["content", "body", "content", 0],
      ["content", "body", "content", 1, "attrs", "body", 0, "component"],
    ]);
    expect(result.issues[0]?.message).toBe("Value does not match any shape this field accepts.");
    expect(result.issues[1]?.code).toBe("unknown_component");
  });

  it("does not let an issue on a sibling field suppress an unrelated vague issue", () => {
    const twoFields = defineBlock({
      name: "two",
      is_root: true,
      fields: [defineField("a", { type: "richtext" }), defineField("b", { type: "text" })],
    });
    const result = validateStory(
      {
        content: {
          component: "two",
          a: {
            type: "doc",
            content: [
              { type: "blok", attrs: { body: [{ _uid: "u", component: "teaser", text: "hi" }] } },
            ],
          },
          b: 42,
        },
      },
      { blocks: { two: twoFields, teaser } },
    );
    expect(result.issues).toHaveLength(2);
    expect(result.issues.map((i) => i.path)).toEqual([
      ["content", "a", "content", 0],
      ["content", "b"],
    ]);
  });
});

describe("validateStory — deny entries", () => {
  const legacy = defineFolder({ name: "Legacy" });
  const legacyArchive = defineFolder({ name: "Archive", parent: legacy });
  const banner = defineBlock({
    name: "banner",
    fields: [defineField("text", { type: "text" })],
  });
  const oldBanner = defineBlock({
    name: "old_banner",
    folder: legacyArchive,
    fields: [defineField("text", { type: "text" })],
  });
  const teaserBlock = defineBlock({
    name: "teaser",
    fields: [defineField("text", { type: "text" })],
  });

  const storyWith = (component: string) => ({
    content: { component: "page", body: [{ component, text: "hi" }] },
  });

  it("rejects a component named in deny", () => {
    const page = defineBlock({
      name: "page",
      is_root: true,
      fields: [defineField("body", { type: "bloks", deny: ["banner"] })],
    });
    const result = validateStory(storyWith("banner"), {
      blocks: { page, banner, teaser: teaserBlock },
    });
    const disallowed = result.issues.find((i) => i.code === "disallowed_component");
    expect(disallowed?.message).toBe(
      'Component "banner" is denied in field "body"; denied: banner.',
    );
  });

  it("accepts a component the deny list does not name", () => {
    const page = defineBlock({
      name: "page",
      is_root: true,
      fields: [defineField("body", { type: "bloks", deny: ["banner"] })],
    });
    const result = validateStory(storyWith("teaser"), {
      blocks: { page, banner, teaser: teaserBlock },
    });
    expect(result.ok).toBe(true);
  });

  it("rejects a component in a nested subfolder of a denied folder", () => {
    const page = defineBlock({
      name: "page",
      is_root: true,
      fields: [defineField("body", { type: "bloks", deny: [legacy] })],
    });
    const result = validateStory(storyWith("old_banner"), {
      blocks: { page, old_banner: oldBanner, teaser: teaserBlock },
    });
    const disallowed = result.issues.find((i) => i.code === "disallowed_component");
    expect(disallowed?.message).toBe(
      'Component "old_banner" is denied in field "body"; denied: folder:Legacy.',
    );
  });

  it("lets a non-empty allow list decide on its own, matching the editor", () => {
    // The editor never consults the denylist while the allow list has entries.
    // Enforcing both would be stricter than the runtime it is validating for.
    // `defineField` rejects the pair, so this is the plain-object form a schema
    // written without the helpers takes.
    const page = defineBlock({
      name: "page",
      is_root: true,
      fields: [{ name: "body", type: "bloks", allow: ["banner"], deny: ["banner"] }],
    });
    const result = validateStory(storyWith("banner"), {
      blocks: { page, banner, teaser: teaserBlock },
    });
    expect(result.issues.find((i) => i.code === "disallowed_component")).toBeUndefined();
  });

  it("enforces deny on bloks embedded in richtext", () => {
    const page = defineBlock({
      name: "page",
      is_root: true,
      fields: [defineField("body", { type: "richtext", deny: ["banner"] })],
    });
    const result = validateStory(
      {
        content: {
          component: "page",
          body: {
            type: "doc",
            content: [
              {
                type: "blok",
                attrs: { id: "x", body: [{ _uid: "uid-1", component: "banner", text: "hi" }] },
              },
            ],
          },
        },
      },
      { blocks: { page, banner } },
    );
    expect(result.issues.find((i) => i.code === "disallowed_component")).toBeDefined();
  });
});

describe("validateStory — layout fields", () => {
  // `defineField` rejects this shape; a schema read from a space can still carry it.
  const form = defineBlock({
    name: "form",
    is_root: true,
    fields: [
      { name: "tab-1", type: "tab", keys: ["title"], required: true },
      { name: "details", type: "section", keys: ["title"], required: true },
      { name: "legacy", type: "group", required: true },
      defineField("title", { type: "text" }),
    ],
  });
  const layoutSchema = { blocks: { form } };

  it("leaves a required layout field to validateSchema", () => {
    const result = validateStory({ content: { component: "form", title: "Hi" } }, layoutSchema);
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it("accepts a layout key left unset", () => {
    const result = validateStory(
      { content: { component: "form", "tab-1": null, details: undefined, legacy: "" } },
      layoutSchema,
    );
    expect(result.issues).toEqual([]);
  });

  it("warns (but does not fail) on a value stored under a layout key", () => {
    const result = validateStory(
      { content: { component: "form", "tab-1": "oops", details__i18n__de: "oops" } },
      layoutSchema,
    );
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([
      expect.objectContaining({
        severity: "warning",
        code: "layout_field_value",
        path: ["content", "tab-1"],
      }),
      expect.objectContaining({
        severity: "warning",
        code: "layout_field_value",
        path: ["content", "details__i18n__de"],
      }),
    ]);
  });
});

describe("validateStory — custom field required keys", () => {
  const blockWithPlugin = (
    options: { required?: boolean; required_fields?: string } = {},
  ): ReturnType<typeof defineBlock> =>
    defineBlock({
      name: "hero",
      is_root: true,
      fields: [
        defineField("meta", {
          type: "custom",
          field_type: "meta-plugin",
          required_fields: "color, size",
          ...options,
        }),
      ],
    });
  const validateMeta = (meta: unknown, hero = blockWithPlugin()) =>
    validateStory({ content: { component: "hero", meta } }, { blocks: { hero } });

  it("should pass when every listed key is filled", () => {
    const result = validateMeta({ color: "#fff", size: 0 });
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it("should report a listed key the plugin value leaves out", () => {
    const result = validateMeta({ color: "#fff" });
    expect(result.ok).toBe(false);
    expect(result.issues).toEqual([
      {
        severity: "error",
        code: "missing_required_field",
        path: ["content", "meta", "size"],
        entity: "block:hero",
        message: 'Missing required field "meta.size" on component "hero".',
      },
    ]);
  });

  it.each([
    { name: "empty string", value: "" },
    { name: "whitespace-only string", value: "  " },
    { name: "false", value: false },
    { name: "null", value: null },
    { name: "empty array", value: [] },
    { name: "empty object", value: {} },
  ])("should treat a listed key holding $name as blank", ({ value }) => {
    const result = validateMeta({ color: value, size: "m" });
    expect(result.issues.map((issue) => issue.path)).toEqual([["content", "meta", "color"]]);
  });

  it("should require the listed keys even when the field itself is optional and unset", () => {
    const result = validateStory(
      { content: { component: "hero" } },
      { blocks: { hero: blockWithPlugin() } },
    );
    expect(result.issues.map((issue) => issue.path)).toEqual([
      ["content", "meta", "color"],
      ["content", "meta", "size"],
    ]);
  });

  it("should report a required, blank field once rather than once per listed key", () => {
    const result = validateMeta({}, blockWithPlugin({ required: true }));
    expect(result.issues.map((issue) => issue.path)).toEqual([["content", "meta"]]);
  });

  it("should ignore blank entries in the list", () => {
    const result = validateMeta(
      { color: "#fff" },
      blockWithPlugin({ required_fields: "color, ," }),
    );
    expect(result.ok).toBe(true);
  });

  it("should not report a key the registered plugin validator already reports", () => {
    const hero = blockWithPlugin({ required_fields: "color" });
    const result = validateStory(
      { content: { component: "hero", meta: {} } },
      {
        blocks: { hero },
        fieldPlugins: {
          meta: defineFieldPlugin({
            fieldType: "meta-plugin",
            value: z.object({ color: z.string() }),
          }),
        },
      },
    );
    expect(result.issues.map((issue) => issue.path)).toEqual([["content", "meta", "color"]]);
    expect(result.issues[0]?.code).toBe("invalid_value");
  });

  it("should hold a translated value to the same listed keys", () => {
    const result = validateStory(
      {
        content: {
          component: "hero",
          meta: { color: "#fff", size: "m" },
          meta__i18n__de: { color: "#000", size: "" },
        },
      },
      { blocks: { hero: blockWithPlugin() } },
    );
    expect(result.issues).toEqual([
      expect.objectContaining({
        code: "missing_required_field",
        path: ["content", "meta__i18n__de", "size"],
        message: 'Missing required field "meta__i18n__de.size" on component "hero".',
      }),
    ]);
  });

  it("should not require the listed keys in a locale nobody has translated", () => {
    const result = validateStory(
      { content: { component: "hero", meta: { color: "#fff", size: "m" }, meta__i18n__de: null } },
      { blocks: { hero: blockWithPlugin() } },
    );
    expect(result.ok).toBe(true);
  });
});

describe("validateStory — conditional required fields", () => {
  const checkout = (address: Parameters<typeof defineField>[1]) =>
    defineBlock({
      name: "checkout",
      is_root: true,
      fields: [
        defineField("address", address),
        defineField("delivery", { type: "boolean" }),
        defineField("region", {
          type: "option",
          options: [
            { name: "EU", value: "eu" },
            { name: "US", value: "us" },
          ],
        }),
        defineField("quantity", { type: "number" }),
        defineField("ships_at", { type: "datetime" }),
        defineField("photo", { type: "asset" }),
        defineField("notes", { type: "richtext" }),
      ],
    });
  const validateCheckout = (
    block: ReturnType<typeof defineBlock>,
    content: Record<string, unknown>,
  ) =>
    validateStory(
      { content: { component: "checkout", ...content } },
      { blocks: { checkout: block } },
    );
  const missingAddress = (result: ReturnType<typeof validateStory>) =>
    result.issues.some(
      (issue) =>
        issue.code === "missing_required_field" && issue.path.join(".") === "content.address",
    );

  it("should require the field while its condition matches", () => {
    const block = checkout({
      type: "textarea",
      conditional_settings: [requiredWhen({ field: "delivery", is: "not_empty" })],
    });
    const result = validateCheckout(block, { delivery: true });
    expect(result.ok).toBe(false);
    expect(result.issues).toEqual([
      {
        severity: "error",
        code: "missing_required_field",
        path: ["content", "address"],
        entity: "block:checkout",
        message: 'Missing required field "address" on component "checkout".',
      },
    ]);
  });

  it("should pass when the conditionally required field holds a value", () => {
    const block = checkout({
      type: "textarea",
      conditional_settings: [requiredWhen({ field: "delivery", is: "not_empty" })],
    });
    expect(validateCheckout(block, { delivery: true, address: "Main St" }).ok).toBe(true);
  });

  it("should not require the field while its condition does not match", () => {
    const block = checkout({
      type: "textarea",
      conditional_settings: [requiredWhen({ field: "delivery", is: "not_empty" })],
    });
    expect(validateCheckout(block, { delivery: false }).ok).toBe(true);
  });

  it("should not match any condition against a sibling the story has never set", () => {
    const block = checkout({
      type: "textarea",
      conditional_settings: [requiredWhen({ field: "delivery", is: "empty" })],
    });
    expect(validateCheckout(block, {}).ok).toBe(true);
    expect(missingAddress(validateCheckout(block, { delivery: false }))).toBe(true);
  });

  it.each([
    {
      name: "equals",
      condition: { field: "region", is: "equals", value: "eu" },
      matching: { region: "eu" },
      other: { region: "us" },
    },
    {
      name: "not_equals",
      condition: { field: "region", is: "not_equals", value: "eu" },
      matching: { region: "us" },
      other: { region: "eu" },
    },
    {
      name: "empty (whitespace)",
      condition: { field: "region", is: "empty" },
      matching: { region: "  " },
      other: { region: "eu" },
    },
    {
      name: "empty (blank richtext)",
      condition: { field: "notes", is: "empty" },
      matching: { notes: { type: "doc", content: [{ type: "paragraph" }] } },
      other: {
        notes: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "Hi" }] }],
        },
      },
    },
    {
      name: "not_empty",
      condition: { field: "quantity", is: "not_empty" },
      matching: { quantity: "3" },
      other: { quantity: "" },
    },
    {
      name: "gt (number)",
      condition: { field: "quantity", is: "gt", value: 10 },
      matching: { quantity: "11" },
      other: { quantity: "10" },
    },
    {
      name: "lt (number)",
      condition: { field: "quantity", is: "lt", value: "10" },
      matching: { quantity: "9.5" },
      other: { quantity: "10" },
    },
    {
      name: "gt (datetime)",
      condition: { field: "ships_at", is: "gt", value: "2026-01-01 00:00" },
      matching: { ships_at: "2026-01-01 00:01" },
      other: { ships_at: "2025-12-31 23:59" },
    },
    {
      name: "lt (datetime)",
      condition: { field: "ships_at", is: "lt", value: "2026-01-01 00:00" },
      matching: { ships_at: "2025-12-31 23:59" },
      other: { ships_at: "2026-01-01 00:00" },
    },
    {
      name: "equals (asset filename)",
      condition: { field: "photo", is: "equals", value: "https://a.storyblok.com/f/1/x.png" },
      matching: {
        photo: { fieldtype: "asset", id: 1, filename: "https://a.storyblok.com/f/1/x.png" },
      },
      other: {
        photo: { fieldtype: "asset", id: 2, filename: "https://a.storyblok.com/f/1/y.png" },
      },
    },
  ] as const)("should evaluate $name conditions", ({ condition, matching, other }) => {
    const block = checkout({
      type: "text",
      conditional_settings: [requiredWhen({ ...condition })],
    });
    expect(missingAddress(validateCheckout(block, matching))).toBe(true);
    expect(missingAddress(validateCheckout(block, other))).toBe(false);
  });

  it("should not order values that are neither numbers nor datetimes", () => {
    const block = checkout({
      type: "text",
      conditional_settings: [requiredWhen({ field: "region", is: "gt", value: "a" })],
    });
    expect(missingAddress(validateCheckout(block, { region: "eu" }))).toBe(false);
  });

  it("should require every condition to match by default", () => {
    const block = checkout({
      type: "text",
      conditional_settings: [
        requiredWhen([
          { field: "delivery", is: "not_empty" },
          { field: "region", is: "equals", value: "eu" },
        ]),
      ],
    });
    expect(missingAddress(validateCheckout(block, { delivery: true, region: "eu" }))).toBe(true);
    expect(missingAddress(validateCheckout(block, { delivery: true, region: "us" }))).toBe(false);
  });

  it("should require only one condition to match with match: any", () => {
    const block = checkout({
      type: "text",
      conditional_settings: [
        requiredWhen(
          [
            { field: "delivery", is: "not_empty" },
            { field: "region", is: "equals", value: "eu" },
          ],
          { match: "any" },
        ),
      ],
    });
    expect(missingAddress(validateCheckout(block, { delivery: false, region: "eu" }))).toBe(true);
    expect(missingAddress(validateCheckout(block, { delivery: false, region: "us" }))).toBe(false);
  });

  it("should apply only the first conditional setting", () => {
    const block = checkout({
      type: "text",
      conditional_settings: [
        requiredWhen({ field: "region", is: "equals", value: "us" }),
        requiredWhen({ field: "region", is: "equals", value: "eu" }),
      ],
    });
    expect(missingAddress(validateCheckout(block, { region: "eu" }))).toBe(false);
  });

  it("should lift a static required flag while a hide rule matches", () => {
    const block = checkout({
      type: "text",
      required: true,
      conditional_settings: [hideWhen({ field: "delivery", is: "empty" })],
    });
    expect(missingAddress(validateCheckout(block, { delivery: false }))).toBe(false);
    expect(missingAddress(validateCheckout(block, { delivery: true }))).toBe(true);
  });

  it("should lift a static required flag while a required: false rule matches", () => {
    const block = checkout({
      type: "text",
      required: true,
      conditional_settings: [
        {
          rule_match: "all",
          rule_conditions: [
            {
              validated_object: { type: "field", field_key: "region", field_attr: "value" },
              validation: "equals",
              value: "us",
            },
          ],
          modifications: [{ required: false }],
        },
      ],
    });
    expect(missingAddress(validateCheckout(block, { region: "us" }))).toBe(false);
    expect(missingAddress(validateCheckout(block, { region: "eu" }))).toBe(true);
  });

  it("should never match a half-configured rule without rule_match", () => {
    const block = checkout({
      type: "text",
      conditional_settings: [
        {
          rule_conditions: [
            {
              validated_object: { type: "field", field_key: "region", field_attr: "value" },
              validation: "equals",
              value: "eu",
            },
          ],
          modifications: [{ required: true }],
        },
      ],
    });
    expect(missingAddress(validateCheckout(block, { region: "eu" }))).toBe(false);
  });

  it("should read the conditions against the siblings of a nested block", () => {
    const item = defineBlock({
      name: "item",
      fields: [
        defineField("gift", { type: "boolean" }),
        defineField("message", {
          type: "text",
          conditional_settings: [requiredWhen({ field: "gift", is: "not_empty" })],
        }),
      ],
    });
    const cart = defineBlock({
      name: "cart",
      is_root: true,
      fields: [
        defineField("gift", { type: "boolean" }),
        defineField("items", { type: "bloks", allow: [item] }),
      ],
    });
    const result = validateStory(
      { content: { component: "cart", gift: true, items: [{ component: "item", gift: false }] } },
      { blocks: { cart, item } },
    );
    expect(result.ok).toBe(true);
  });
});
