import { describe, expectTypeOf, it } from "vitest";
import { type Block, defineBlock, type NestableBlock, type RootBlock } from "./define-block";
import { defineField } from "./define-field";
import { defineFolder } from "./define-folder";

describe("defineBlock", () => {
  it("should preserve literal name type", () => {
    const comp = defineBlock({
      name: "hero",
      fields: [defineField("title", { type: "text" })],
    });
    expectTypeOf(comp.name).toEqualTypeOf<"hero">();
  });

  it("should preserve is_root: true literal", () => {
    const pageBlock = defineBlock({ name: "page", is_root: true, fields: [] });
    expectTypeOf(pageBlock.is_root).toEqualTypeOf<true>();
  });

  it("should preserve is_nestable: false literal", () => {
    const pageBlock = defineBlock({ name: "page", is_nestable: false, fields: [] });
    expectTypeOf(pageBlock.is_nestable).toEqualTypeOf<false>();
  });

  it("should default is_root to false when not provided", () => {
    const pageBlock = defineBlock({ name: "page", fields: [] });
    expectTypeOf(pageBlock.is_root).toEqualTypeOf<false>();
  });

  it("should default is_nestable to true when not provided", () => {
    const pageBlock = defineBlock({ name: "page", fields: [] });
    expectTypeOf(pageBlock.is_nestable).toEqualTypeOf<true>();
  });

  it("should accept a string or null description", () => {
    const testBlock = defineBlock({ name: "test", description: "A test block", fields: [] });
    const nullDescriptionBlock = defineBlock({ name: "test", description: null, fields: [] });
    expectTypeOf(testBlock.description).toEqualTypeOf<string | null | undefined>();
    expectTypeOf(nullDescriptionBlock.description).toEqualTypeOf<string | null | undefined>();
  });

  it("should accept the component_group_uuid escape hatch", () => {
    const testBlock = defineBlock({ name: "test", component_group_uuid: "group-uuid", fields: [] });
    expectTypeOf(testBlock.component_group_uuid).toEqualTypeOf<string | null | undefined>();
  });

  it("should accept current and legacy icon names", () => {
    defineBlock({ name: "test", icon: "mouse-pointer", fields: [] });
    defineBlock({ name: "test", icon: "block-tag", fields: [] });
  });

  it("should accept an unset icon", () => {
    defineBlock({ name: "test", icon: null, fields: [] });
    defineBlock({ name: "test", icon: "", fields: [] });
  });

  it("should reject an unknown icon name", () => {
    // @ts-expect-error "mouse-pionter" is not a block icon
    defineBlock({ name: "test", icon: "mouse-pionter", fields: [] });
    // @ts-expect-error a plain string may hold any name
    defineBlock({ name: "test", icon: String("mouse-pointer"), fields: [] });
  });

  it("should accept a spread block with an icon", () => {
    const base = defineBlock({ name: "base", icon: "tag", fields: [] });
    const extended = defineBlock({ ...base, name: "extended" });
    expectTypeOf(extended.name).toEqualTypeOf<"extended">();
  });

  it("should keep any icon name on the Block type", () => {
    expectTypeOf<Block["icon"]>().toEqualTypeOf<string | null | undefined>();
  });

  it("should type folder as the path literal", () => {
    const heros = defineFolder({ name: "Heros" });
    const block = defineBlock({ name: "hero", folder: heros, fields: [] });
    expectTypeOf(block.folder).toEqualTypeOf<"Heros">();
  });
});

const fields = [defineField("title", { type: "text" })];

const _pageBlock = defineBlock({ name: "page", is_root: true, is_nestable: false, fields });
const _heroBlock = defineBlock({ name: "hero", is_root: true, fields }); // nestable by default
const _teaserBlock = defineBlock({ name: "teaser", fields }); // not root, nestable by default

type Schema = typeof _pageBlock | typeof _heroBlock | typeof _teaserBlock;

describe("RootBlock", () => {
  it("should include only blocks with is_root: true", () => {
    type Roots = RootBlock<Schema>;
    // page and hero have is_root: true
    expectTypeOf<Roots["name"]>().toEqualTypeOf<"page" | "hero">();
  });

  it("should exclude blocks without is_root: true", () => {
    type Roots = RootBlock<Schema>;
    // teaser defaults to is_root: false — must not appear
    type HasTeaser = "teaser" extends Roots["name"] ? true : false;
    expectTypeOf<HasTeaser>().toEqualTypeOf<false>();
  });
});

describe("NestableBlock", () => {
  it("should include only blocks with is_nestable: true", () => {
    type Nestable = NestableBlock<Schema>;
    // hero and teaser are nestable; page has is_nestable: false
    expectTypeOf<Nestable["name"]>().toEqualTypeOf<"hero" | "teaser">();
  });

  it("should exclude blocks with is_nestable: false", () => {
    type Nestable = NestableBlock<Schema>;
    type HasPage = "page" extends Nestable["name"] ? true : false;
    expectTypeOf<HasPage>().toEqualTypeOf<false>();
  });
});
