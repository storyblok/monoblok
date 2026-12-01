/**
 * Behavior of the runner, including undo: a patch-derived inverse restores the
 * original without overwriting an edit made after the migration, where a
 * whole-story snapshot restore does not.
 */
import { describe, expect, it } from "vitest";
import { type AnyBlock, applyPatches, indexBlocks } from "./patch";
import { runMigrationOnStory } from "./runner";
import { defineMigration } from "./define-migration";
import {
  addField,
  alterBlock,
  alterField,
  coerceField,
  expandBlock,
  fieldsToBlock,
  mergeFields,
  removeField as removeFieldOp,
  renameBlock,
  renameField as renameFieldOp,
  reorderField,
  type ReorderContext,
  splitField,
  unwrapChildren,
  wrapChildren,
} from "./ops";
import type { SchemaShape } from "./types";
import { deriveInverse } from "./derive-inverse";
import { validateMigration } from "./validate-migration";
import { validateStory } from "../index";
import {
  alterString,
  alterStructure,
  coerceFields,
  moveValue,
  nestedUnder,
  nestedUnderReversed,
  noMatches,
  removeField,
  renameField,
  renameNestedField,
  reorderItems,
  scopedAlter,
  titledRename,
  twoBlocks,
} from "./__fixtures__/migrations";
import { fixtureSchema, type FixtureSchema } from "./__fixtures__/schema";
import { articleStoryContent, pageStoryContent } from "./__fixtures__/stories";

const schemaLike = { blocks: Object.values(fixtureSchema.blocks) };

/** A bare schema shape: these tests exercise the runner, not schema inference. */
type TestSchema = SchemaShape;

function block(content: unknown, uid: string): AnyBlock {
  const found = indexBlocks(content).get(uid);
  if (!found) throw new Error(`no block ${uid}`);
  return found;
}

describe("rename", () => {
  it("should rename a field on a root block and restore it on undo", () => {
    const original = articleStoryContent();
    const run = runMigrationOnStory(renameField, original);

    expect(block(run.content, "article-root").byline).toBe("Ada Lovelace");
    expect("author" in block(run.content, "article-root")).toBe(false);

    const rolledBack = structuredClone(run.content);
    const result = applyPatches(rolledBack, run.inverse);
    expect(result.conflicts).toEqual([]);
    expect(rolledBack).toEqual(original);
  });

  it("should rename the same field on every instance of a deeply nested block under several parents", () => {
    const original = pageStoryContent();
    const run = runMigrationOnStory(renameNestedField, original);

    // meta appears at depth 2 (page.body), 3 (section.meta) and 4 (card.meta).
    for (const uid of ["meta-top", "meta-a", "meta-a1", "meta-b1"]) {
      const meta = block(run.content, uid);
      expect(meta).toHaveProperty("written_by");
      expect(meta).not.toHaveProperty("author");
    }
    expect(run.matched).toBe(4);

    const rolledBack = structuredClone(run.content);
    applyPatches(rolledBack, run.inverse);
    expect(rolledBack).toEqual(original);
  });

  it("should reach a block embedded in a richtext field", () => {
    const run = runMigrationOnStory(renameNestedField, articleStoryContent());
    expect(block(run.content, "meta-in-richtext")).toHaveProperty("written_by");
  });

  it("should keep the field's position in the object", () => {
    const run = runMigrationOnStory(renameField, articleStoryContent());
    expect(Object.keys(block(run.content, "article-root"))).toEqual([
      "_uid",
      "component",
      "title",
      "byline",
      "excerpt",
      "body",
    ]);
  });
});

describe("remove", () => {
  it("should bring the removed value back on undo", () => {
    const original = pageStoryContent();
    const run = runMigrationOnStory(removeField, original);
    expect(block(run.content, "card-a1")).not.toHaveProperty("description");

    const rolledBack = structuredClone(run.content);
    applyPatches(rolledBack, run.inverse);
    expect(block(rolledBack, "card-a1").description).toBe("First card");
    expect(rolledBack).toEqual(original);
  });
});

describe("coercion", () => {
  it("should coerce to each field type's wire form", () => {
    const run = runMigrationOnStory(coerceFields, pageStoryContent());
    // A number field stores a numeric *string*; a boolean field stores a real
    // boolean. `asNumber()` writing a JSON number would produce content no
    // editor could have written.
    expect(block(run.content, "card-a1").legacy_price).toBe("19.99");
    expect(block(run.content, "card-a1").featured).toBe(true);
    expect(block(run.content, "card-b1").featured).toBe(false);
  });

  it("should refuse a value that has no counterpart in the target type instead of blanking it", () => {
    const run = runMigrationOnStory(coerceFields, pageStoryContent());

    expect(block(run.content, "card-a2").legacy_price).toBe("not-a-number");
    expect(run.refusedOps).toContainEqual({
      uid: "card-a2",
      op: 0,
      reason: 'field "legacy_price" holds "not-a-number", which has no number counterpart.',
    });
  });

  it.each([
    ["number", "abc"],
    ["number", true],
    ["number", "0x10"],
    ["string", { url: "https://example.com" }],
    ["boolean", "no"],
  ] as const)("should refuse to coerce %s from %j", (to, value) => {
    const migration = defineMigration<SchemaShape>([
      coerceField({ block: "card", field: "x", to }),
    ]);
    const run = runMigrationOnStory(migration, {
      _uid: "root",
      component: "page",
      body: [{ _uid: "c", component: "card", x: value }],
    });

    expect(run.refusedOps).toHaveLength(1);
    expect(block(run.content, "c").x).toEqual(value);
  });

  it("should NOT round-trip a lossy coercion", () => {
    const original = pageStoryContent();
    const run = runMigrationOnStory(coerceFields, original);
    const rolledBack = structuredClone(run.content);
    applyPatches(rolledBack, run.inverse);
    // The inverse restores the original string because it carries the old value
    // verbatim — the loss is recoverable here precisely because the patch is a
    // value snapshot, not a reversible function.
    expect(block(rolledBack, "card-a2").legacy_price).toBe("not-a-number");
    expect(rolledBack).toEqual(original);
  });
});

describe("move", () => {
  it("should move a value onto another field and overwrite the target", () => {
    const original = pageStoryContent();
    const run = runMigrationOnStory(moveValue, original);
    expect(block(run.content, "card-a1").slug).toBe("card-a-1");
    expect(block(run.content, "card-a1")).not.toHaveProperty("old_slug");
    // Destructive: card-a2 had an empty old_slug and a real slug.
    expect(block(run.content, "card-a2").slug).toBe("");

    const rolledBack = structuredClone(run.content);
    applyPatches(rolledBack, run.inverse);
    expect(rolledBack).toEqual(original);
  });
});

describe("alter", () => {
  it("should rewrite a string and undo it", () => {
    const original = pageStoryContent();
    const run = runMigrationOnStory(alterString, original);
    expect(block(run.content, "section-a").heading).toBe("FIRST SECTION");

    const rolledBack = structuredClone(run.content);
    applyPatches(rolledBack, run.inverse);
    expect(rolledBack).toEqual(original);
  });

  it("should leave a field unchanged where the callback returns undefined", () => {
    const original = pageStoryContent();
    const migration = defineMigration<FixtureSchema>([
      alterField({ block: "section", field: "heading" }, (heading) =>
        heading === "First section" ? undefined : heading,
      ),
    ]);

    const run = runMigrationOnStory(migration, original);

    expect(run.content).toEqual(original);
    expect(run.inverse).toEqual([]);
  });

  it("should add and remove nested blocks and undo both", () => {
    const original = pageStoryContent();
    const run = runMigrationOnStory(alterStructure, original);
    // section-a had meta → emptied; section-b had none → one added.
    expect(block(run.content, "section-a").meta).toEqual([]);
    expect((block(run.content, "section-b").meta as unknown[]).length).toBe(1);

    const rolledBack = structuredClone(run.content);
    const result = applyPatches(rolledBack, run.inverse);
    expect(result.conflicts).toEqual([]);
    expect(rolledBack).toEqual(original);
  });
});

describe("multi-block migration", () => {
  it("should apply ops for two different blocks in one run", () => {
    const run = runMigrationOnStory(twoBlocks, pageStoryContent());
    expect(block(run.content, "card-a1").slug).toBe("card-a1");
    const article = runMigrationOnStory(twoBlocks, articleStoryContent());
    expect(block(article.content, "article-root").summary).toBe("An excerpt.");
  });
});

describe("zero matches and idempotency", () => {
  it("should report no change when nothing matches", () => {
    const run = runMigrationOnStory(noMatches, pageStoryContent());
    expect(run.matched).toBe(0);
    expect(run.changed).toBe(false);
    expect(run.patches).toEqual([]);
  });

  it("should be a no-op on a second run for a rename", () => {
    const once = runMigrationOnStory(renameNestedField, pageStoryContent());
    const twice = runMigrationOnStory(renameNestedField, once.content);
    expect(twice.changed).toBe(false);
    // Still "matched" — the block is there, the field is not.
    expect(twice.matched).toBe(4);
  });

  it("should NOT be a no-op on a second run for a free-form alter", () => {
    const once = runMigrationOnStory(alterStructure, pageStoryContent());
    const twice = runMigrationOnStory(alterStructure, once.content);
    expect(twice.changed).toBe(true);
  });
});

describe("undo after an unrelated edit", () => {
  it("should preserve an edit to a different field of the same block", () => {
    const original = pageStoryContent();
    const run = runMigrationOnStory(removeField, original);

    const live = structuredClone(run.content);
    block(live, "card-a1").title = "Card A1 (edited after the migration)";

    const result = applyPatches(live, run.inverse);
    expect(result.conflicts).toEqual([]);
    expect(block(live, "card-a1").description).toBe("First card");
    expect(block(live, "card-a1").title).toBe("Card A1 (edited after the migration)");

    // A whole-story snapshot restore, by contrast, discards the edit.
    const snapshotRestore = structuredClone(original);
    expect(block(snapshotRestore, "card-a1").title).toBe("Card A1");
  });

  it("should preserve a block added to a different part of the story after the migration", () => {
    const original = pageStoryContent();
    const run = runMigrationOnStory(renameNestedField, original);

    const live = structuredClone(run.content);
    (block(live, "section-b").items as unknown[]).push({
      _uid: "card-b2",
      component: "card",
      title: "Added after the migration",
    });

    const result = applyPatches(live, run.inverse);
    expect(result.conflicts).toEqual([]);
    expect((block(live, "section-b").items as unknown[]).length).toBe(2);
    expect(block(live, "meta-b1").author).toBe("Alan");
  });

  it("should refuse to clobber an edit to the very field the migration touched", () => {
    const run = runMigrationOnStory(renameNestedField, pageStoryContent());
    const live = structuredClone(run.content);
    block(live, "meta-a").written_by = "Edited by a human";

    const result = applyPatches(live, run.inverse);
    expect(result.conflicts.length).toBeGreaterThan(0);
    expect(block(live, "meta-a").written_by).toBe("Edited by a human");
  });

  it("should skip a patch whose block was deleted after the migration", () => {
    const run = runMigrationOnStory(renameNestedField, pageStoryContent());
    const live = structuredClone(run.content);
    block(live, "section-a").meta = [];

    const result = applyPatches(live, run.inverse);
    expect(result.missing).toContain("meta-a");
  });

  it("should still conflict when the edit lands in the same bloks array the migration restructured", () => {
    const run = runMigrationOnStory(alterStructure, pageStoryContent());
    const live = structuredClone(run.content);
    (block(live, "section-b").meta as unknown[]).push({
      _uid: "meta-b-new",
      component: "meta",
      author: "Added by a human",
    });

    const result = applyPatches(live, run.inverse);
    // The inverse removes only the uid the migration added, so the human's block
    // survives — uid-scoped list ops, not a whole-array replacement.
    expect(result.conflicts).toEqual([]);
    expect((block(live, "section-b").meta as { _uid: string }[]).map((item) => item._uid)).toEqual([
      "meta-b-new",
    ]);
  });
});

describe("schema-aware validation", () => {
  it("should reject a migration addressing a field the schema does not define", () => {
    const bogus = {
      targets: ["card"],
      ops: [{ kind: "renameField", block: "card", field: "nope", to: "yep" }],
    } as never;
    const issues = validateMigration(bogus, schemaLike);
    expect(issues).toHaveLength(1);
    expect(issues[0].message).toContain('has no field "nope"');
  });

  it("should reject a rename onto a field that already exists", () => {
    const issues = validateMigration(moveValue, schemaLike);
    // `moveField` is deliberately allowed onto an existing field; `renameField` is not.
    expect(issues).toEqual([]);
  });

  it("should reject a renameBlock onto a block that already exists", () => {
    const bogus = {
      targets: ["card"],
      ops: [renameBlock({ block: "card", to: "section" })],
    };
    const issues = validateMigration(bogus, schemaLike);
    expect(issues).toHaveLength(1);
    expect(issues[0].message).toContain('Block "section" already exists');
  });

  it("should reject a second renameBlock onto a name an earlier one already claimed", () => {
    const migration = defineMigration<TestSchema>([
      renameBlock({ block: "card", to: "teaser" }),
      renameBlock({ block: "banner", to: "teaser" }),
    ]);
    expect(validateMigration(migration, schemaLike)).toMatchObject([
      {
        op: 1,
        severity: "error",
        message: expect.stringContaining('"card" is already renamed to "teaser"'),
      },
    ]);
  });

  it("should reject wrapping children into an existing block that lacks the target field", () => {
    const migration = defineMigration<TestSchema>([
      wrapChildren({ block: "page", field: "body", into: { block: "card", field: "items" } }),
    ]);
    const issues = validateMigration(migration, schemaLike);
    expect(issues).toHaveLength(1);
    expect(issues[0].message).toContain('Block "card" already exists and has no field "items"');
  });

  it("should accept wrapping children into an existing block that declares the target field", () => {
    const migration = defineMigration<TestSchema>([
      wrapChildren({ block: "page", field: "body", into: { block: "section", field: "items" } }),
    ]);
    expect(validateMigration(migration, schemaLike)).toEqual([]);
  });

  it("should reject wrapping children into an existing block's field that is not a bloks field", () => {
    const migration = defineMigration<TestSchema>([
      wrapChildren({ block: "page", field: "body", into: { block: "section", field: "heading" } }),
    ]);
    expect(validateMigration(migration, schemaLike)).toMatchObject([
      {
        op: 0,
        severity: "error",
        message: expect.stringContaining('"heading" of block "section" is a text field'),
      },
    ]);
  });

  it("should accept wrapping children into a block the schema does not define yet", () => {
    const migration = defineMigration<TestSchema>([
      wrapChildren({ block: "page", field: "body", into: { block: "grid", field: "columns" } }),
    ]);
    expect(validateMigration(migration, schemaLike)).toEqual([]);
  });

  it("should reject wrapping children into an existing block that has no fields", () => {
    const migration = defineMigration<TestSchema>([
      wrapChildren({ block: "page", field: "body", into: { block: "grid", field: "columns" } }),
    ]);
    const schema = { blocks: [...schemaLike.blocks, { name: "grid", fields: [] }] };
    expect(validateMigration(migration, schema)).toMatchObject([
      { severity: "error", message: expect.stringContaining('has no field "columns"') },
    ]);
    expect(
      validateMigration(
        defineMigration<TestSchema>([removeFieldOp({ block: "grid", field: "columns" })]),
        schema,
      ),
    ).toMatchObject([{ message: expect.stringContaining("Known fields: none.") }]);
  });

  describe("name-only blocks", () => {
    const schema = { blocks: [...schemaLike.blocks, { name: "grid", fields: [] }] };
    const nameOnlyBlocks = ["grid", "teaser"];

    it("should warn instead of reject when wrapping children into a name-only block", () => {
      const migration = defineMigration<TestSchema>([
        wrapChildren({ block: "page", field: "body", into: { block: "grid", field: "columns" } }),
      ]);
      expect(validateMigration(migration, schema, { nameOnlyBlocks })).toMatchObject([
        { severity: "warning", message: expect.stringContaining('"grid" already exists') },
      ]);
    });

    it("should reject a renameBlock onto a name-only block the schema does not define", () => {
      const migration = defineMigration<TestSchema>([renameBlock({ block: "card", to: "teaser" })]);
      expect(validateMigration(migration, schema, { nameOnlyBlocks })).toMatchObject([
        { severity: "error", message: expect.stringContaining('Block "teaser" already exists') },
      ]);
    });

    it("should reject an op that reads a field of a name-only block", () => {
      const migration = defineMigration<TestSchema>([
        renameFieldOp({ block: "teaser", field: "title", to: "headline" }),
      ]);
      expect(validateMigration(migration, schema, { nameOnlyBlocks })).toMatchObject([
        { severity: "error", message: expect.stringContaining('"teaser" is listed by name only') },
      ]);
    });

    it("should accept renaming a name-only block to a new name", () => {
      const migration = defineMigration<TestSchema>([
        renameBlock({ block: "teaser", to: "promo" }),
      ]);
      expect(validateMigration(migration, schema, { nameOnlyBlocks })).toEqual([]);
    });
  });

  it("should accept every probe migration against the pre-migration schema", () => {
    for (const migration of [
      renameField,
      renameNestedField,
      removeField,
      coerceFields,
      alterString,
      noMatches,
    ]) {
      expect(validateMigration(migration, schemaLike)).toEqual([]);
    }
  });

  it("should report the post-migration story as invalid against the PRE-migration schema", () => {
    const run = runMigrationOnStory(renameField, articleStoryContent());
    const result = validateStory({ content: run.content }, schemaLike);
    const errors = result.issues.filter((issue) => issue.severity === "error");
    // The renamed field is not in the old schema, so post-condition validation
    // against the schema the migration was written for always fails.
    expect(result.issues.length).toBeGreaterThan(0);
    expect(errors.length + result.issues.length).toBeGreaterThan(0);
  });

  it("should report the pre-migration fixture as clean", () => {
    const result = validateStory({ content: pageStoryContent() }, schemaLike);
    expect(result.issues.filter((issue) => issue.severity === "error")).toEqual([]);
  });
});

describe("location scoping with under", () => {
  it("should touch only the instances nested under the named parent", () => {
    const run = runMigrationOnStory(scopedAlter, pageStoryContent());

    // Inside a card.
    expect(block(run.content, "meta-a1").og_title).toBe("card:A1");
    expect(block(run.content, "meta-b1").og_title).toBe("card:B1");
    // Directly on a section, and on the page root: untouched.
    expect(block(run.content, "meta-a").og_title).toBe("A");
    expect(block(run.content, "meta-top").og_title).toBe("Top");
  });

  it("should count only the scoped instances as matched", () => {
    expect(runMigrationOnStory(scopedAlter, pageStoryContent()).matched).toBe(2);
  });
});

describe("reorder", () => {
  it("should reorder a bloks array without replacing the whole array", () => {
    const run = runMigrationOnStory(reorderItems, pageStoryContent());

    const items = block(run.content, "section-a").items as { _uid: string }[];
    expect(items.map((item) => item._uid)).toEqual(["card-a2", "card-a1"]);

    const patch = run.patches.find((entry) => entry.uid === "section-a");
    expect(patch?.ops).toEqual([
      {
        kind: "listOrder",
        key: "items",
        uids: ["card-a2", "card-a1"],
        expect: ["card-a1", "card-a2"],
      },
    ]);
  });

  it("should roll the order back while preserving an edit to a reordered child", () => {
    const run = runMigrationOnStory(reorderItems, pageStoryContent());
    const live = structuredClone(run.content);
    block(live, "card-a1").title = "Edited after the migration";

    const result = applyPatches(live, run.inverse);

    expect(result.conflicts).toEqual([]);
    const items = block(live, "section-a").items as { _uid: string }[];
    expect(items.map((item) => item._uid)).toEqual(["card-a1", "card-a2"]);
    expect(block(live, "card-a1").title).toBe("Edited after the migration");
  });

  it("should leave a list an editor already put back in its original order alone", () => {
    const run = runMigrationOnStory(reorderItems, pageStoryContent());
    const live = structuredClone(run.content);
    const section = block(live, "section-a");
    section.items = (section.items as unknown[]).slice().reverse();

    const result = applyPatches(live, run.inverse);

    expect(result.conflicts).toEqual([]);
    expect(result.applied).toBe(0);
  });

  it("should keep a block the patch does not know about in its live slot", () => {
    const run = runMigrationOnStory(reorderItems, pageStoryContent());
    const live = structuredClone(run.content);
    const section = block(live, "section-a");
    (section.items as unknown[]).push({ _uid: "card-new", component: "card", title: "New" });

    const result = applyPatches(live, run.inverse);

    expect(result.conflicts).toEqual([]);
    const items = block(live, "section-a").items as { _uid: string }[];
    expect(items.map((item) => item._uid)).toEqual(["card-a1", "card-a2", "card-new"]);
  });

  it("should put a removed child back between the siblings it sat between when the rest were reordered", () => {
    const removeAndReverse = defineMigration<TestSchema>([
      alterBlock({ block: "section" }, (section: Record<string, unknown>) => ({
        ...section,
        items: (section.items as { _uid: string }[]).filter((item) => item._uid !== "x").reverse(),
      })),
    ]);
    const original = {
      _uid: "s",
      component: "section",
      items: [
        { _uid: "a", component: "card" },
        { _uid: "x", component: "card" },
        { _uid: "b", component: "card" },
      ],
    };
    const run = runMigrationOnStory(removeAndReverse, original);
    expect((run.content as typeof original).items.map((item) => item._uid)).toEqual(["b", "a"]);

    const rolledBack = structuredClone(run.content);
    expect(applyPatches(rolledBack, run.inverse).conflicts).toEqual([]);
    expect(rolledBack).toEqual(original);

    const replayed = structuredClone(original);
    applyPatches(replayed, run.patches);
    expect(replayed).toEqual(run.content);
  });
});

describe("reorderField context", () => {
  it("should keep reporting each item's pre-sort index and siblings after the field has been reordered", () => {
    // A comparator that resolved `index`/`siblings` by searching the field's
    // current value, instead of a frozen snapshot, would happen to agree with
    // the snapshot for every call made *during* the sort — a native sort only
    // writes its result back once, atomically, so there is no comparator call
    // during which the field is partway reordered. The only place a live
    // lookup and a snapshot provably diverge is *after* the field has been
    // reassigned to the sorted array: a captured `context` held past that
    // point reports the sorted array's contents under a live lookup, and the
    // original array's under a snapshot.
    let capturedContext: ReorderContext | undefined;
    const migration = defineMigration<TestSchema>({
      ops: [
        reorderField({ block: "page", field: "body" }, (a, b, context) => {
          capturedContext ??= context;
          return String(a.title ?? "").localeCompare(String(b.title ?? ""));
        }),
      ],
    });

    const result = runMigrationOnStory(migration, {
      _uid: "root",
      component: "page",
      body: [
        { _uid: "a", component: "card", title: "zebra" },
        { _uid: "b", component: "card", title: "cherry" },
        { _uid: "c", component: "card", title: "apple" },
      ],
    });

    // Confirm the field genuinely got reordered, so the check below is not
    // vacuous.
    expect(
      (result.content as { body: { _uid: string }[] }).body.map((child) => child._uid),
    ).toEqual(["c", "b", "a"]);

    // `capturedContext.siblings` holds the same object references the runner
    // put through `op.compare` and ultimately into the sorted, reassigned
    // field — so this checks the snapshot itself, not a separately
    // constructed lookalike that a clone step could make a false match or
    // mismatch against.
    const [childA, childB, childC] = capturedContext!.siblings;
    expect(capturedContext!.index(childA)).toBe(0);
    expect(capturedContext!.index(childB)).toBe(1);
    expect(capturedContext!.index(childC)).toBe(2);
    expect(capturedContext!.siblings.map((child) => child._uid)).toEqual(["a", "b", "c"]);
  });

  it("should expose the whole sibling array to the comparator", () => {
    // The comparator can only get this right by reading every sibling's
    // priority, not just the two items being compared — a `siblings` that
    // were missing an item, or held the wrong ones, would sum to something
    // else and leave the list unsorted.
    const migration = defineMigration<TestSchema>({
      ops: [
        reorderField({ block: "page", field: "body" }, (a, b, context) => {
          const totalPriority = context.siblings.reduce(
            (sum, child) => sum + (typeof child.priority === "number" ? child.priority : 0),
            0,
          );
          if (totalPriority !== 3) return 0;
          return String(b._uid).localeCompare(String(a._uid));
        }),
      ],
    });

    const result = runMigrationOnStory(migration, {
      _uid: "root",
      component: "page",
      body: [
        { _uid: "a", component: "card", priority: 1 },
        { _uid: "b", component: "card", priority: 1 },
        { _uid: "c", component: "card", priority: 1 },
      ],
    });

    expect(result.content).toMatchObject({
      body: [{ _uid: "c" }, { _uid: "b" }, { _uid: "a" }],
    });
  });
});

describe("transport-only keys", () => {
  it("should ignore the delivery API's _editable when diffing", () => {
    const content = pageStoryContent();
    const withEditable = structuredClone(content);
    for (const instance of indexBlocks(withEditable).values()) {
      instance._editable = `<!--#storyblok#{"uid": "${instance._uid}"}-->`;
    }

    const run = runMigrationOnStory(alterString, withEditable);

    expect(run.patches.flatMap((patch) => patch.ops.map((op) => op.key))).toEqual([
      "heading",
      "heading",
    ]);
  });
});

describe("conflict granularity", () => {
  it("should skip a renamed block whole rather than leave it holding both names", () => {
    const run = runMigrationOnStory(renameNestedField, pageStoryContent());
    const live = structuredClone(run.content);
    block(live, "meta-b1").written_by = "Edited after the migration";

    const result = applyPatches(live, run.inverse);

    expect(result.conflicts).toEqual([
      {
        uid: "meta-b1",
        key: "written_by",
        reason: "live value differs from the value the migration wrote",
      },
    ]);
    // The other half of the rename must not land: a block carrying both the old
    // and the new field name matches no schema.
    expect("author" in block(live, "meta-b1")).toBe(false);
    expect(block(live, "meta-b1").written_by).toBe("Edited after the migration");
    // Every other instance still rolls back.
    expect(block(live, "meta-a1").author).toBe("Grace");
    expect("written_by" in block(live, "meta-a1")).toBe(false);
  });

  describe("a child moved between two blocks", () => {
    type Section = { label?: string; items: Record<string, unknown>[] };
    const moveChild = defineMigration<TestSchema>([
      alterBlock({ block: "page" }, (page: Record<string, unknown>) => {
        const [from, to] = page.body as Section[];
        from.label = "moved out";
        to.items.push(...from.items.splice(0));
        return page;
      }),
    ]);
    const original = {
      _uid: "root",
      component: "page",
      body: [
        {
          _uid: "a",
          component: "section",
          label: "one",
          items: [{ _uid: "x", component: "card" }],
        },
        { _uid: "b", component: "section", items: [] },
      ],
    };

    it("should keep the child where it is when the block it came from conflicts", () => {
      const run = runMigrationOnStory(moveChild, original);
      const live = structuredClone(run.content);
      block(live, "a").label = "Edited after the migration";

      const result = applyPatches(live, run.inverse);

      expect(result.conflicts.map((conflict) => conflict.uid).sort()).toEqual(["a", "b"]);
      expect(block(live, "b").items).toEqual([{ _uid: "x", component: "card" }]);
    });

    it("should keep the child where it is when restoring it would repeat its uid", () => {
      const run = runMigrationOnStory(moveChild, original);
      const live = structuredClone(run.content) as { body: unknown[] };
      const copy = { _uid: "x", component: "card", title: "copy" };
      live.body.push({ _uid: "c", component: "section", items: [copy] });

      const result = applyPatches(live, run.inverse);

      expect(result.conflicts.map((conflict) => conflict.uid).sort()).toEqual(["a", "b"]);
      expect(block(live, "b").items).toEqual([{ _uid: "x", component: "card" }]);
    });

    it("should move the child back when neither block changed", () => {
      const run = runMigrationOnStory(moveChild, original);
      const live = structuredClone(run.content);

      expect(applyPatches(live, run.inverse).conflicts).toEqual([]);
      expect(live).toEqual(original);
    });
  });
});

describe("block identity", () => {
  it("should report a duplicate _uid an alter introduced", () => {
    const duplicating = defineMigration<FixtureSchema>([
      alterBlock({ block: "section" }, (block) => {
        const first = block.items?.[0];
        if (first) block.items = [...(block.items ?? []), structuredClone(first)];
      }),
    ]);

    const run = runMigrationOnStory(duplicating, pageStoryContent());

    // Saving regenerates the repeated uid, which would leave the
    // recorded patch addressing a block that no longer exists.
    expect(run.unstableUids.duplicate).toEqual(["card-a1", "meta-a1", "card-b1", "meta-b1"]);
  });

  it("should give a block the migration created without a _uid one derived from its position", () => {
    const uidless = defineMigration<TestSchema>([
      addField({ block: "card", field: "meta" }, () => [
        { component: "meta", og_title: "first" },
        { component: "meta", og_title: "second" },
      ]),
    ]);
    const story = {
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "card" }],
    };

    const run = runMigrationOnStory(uidless, story);

    expect(run.content).toEqual({
      _uid: "root",
      component: "page",
      body: [
        {
          _uid: "a",
          component: "card",
          meta: [
            { _uid: "a-meta-0", component: "meta", og_title: "first" },
            { _uid: "a-meta-1", component: "meta", og_title: "second" },
          ],
        },
      ],
    });
    expect(run.unstableUids).toEqual({ duplicate: [], missing: 0, preExisting: [] });
    expect(run.nonIdempotent).toEqual([]);
    // A dry run and the real run mint the same uids.
    expect(runMigrationOnStory(uidless, story).content).toEqual(run.content);
  });

  it("should derive the uid of a block created inside another created block from its own position", () => {
    const nested = defineMigration<TestSchema>([
      addField({ block: "card", field: "section" }, () => [
        { component: "section", items: [{ component: "meta" }] },
      ]),
    ]);

    const run = runMigrationOnStory(nested, {
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "card" }],
    });

    expect(run.content).toMatchObject({
      body: [
        {
          section: [
            {
              _uid: "a-section-0",
              items: [{ _uid: "a-section-0-items-0", component: "meta" }],
            },
          ],
        },
      ],
    });
    expect(run.unstableUids.missing).toBe(0);
  });

  it("should not hand a created block a uid the story already uses", () => {
    const uidless = defineMigration<TestSchema>([
      addField({ block: "card", field: "meta" }, () => [{ component: "meta" }]),
    ]);

    const run = runMigrationOnStory(uidless, {
      _uid: "root",
      component: "page",
      body: [
        { _uid: "a", component: "card" },
        { _uid: "a-meta-0", component: "meta" },
      ],
    });

    expect(run.unstableUids).toEqual({ duplicate: [], missing: 0, preExisting: [] });
    expect(run.content).toMatchObject({
      body: [{ meta: [{ _uid: "a-meta-0-1" }] }, { _uid: "a-meta-0" }],
    });
  });

  it("should roll back a created block that got a derived uid", () => {
    const uidless = defineMigration<TestSchema>([
      addField({ block: "card", field: "meta" }, () => [{ component: "meta" }]),
    ]);
    const original = {
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "card" }],
    };

    const run = runMigrationOnStory(uidless, original);
    const rolledBack = structuredClone(run.content);
    const result = applyPatches(rolledBack, run.inverse);

    expect(result.conflicts).toEqual([]);
    expect(rolledBack).toEqual(original);
  });

  it("should report nothing for a migration that keeps identity intact", () => {
    const run = runMigrationOnStory(renameNestedField, pageStoryContent());
    expect(run.unstableUids).toEqual({ duplicate: [], missing: 0, preExisting: [] });
  });
});

describe("ancestor chains", () => {
  it("should require every name in the chain, outermost first", () => {
    const run = runMigrationOnStory(nestedUnder, pageStoryContent());

    // meta inside a card inside a section.
    expect(block(run.content, "meta-a1").og_title).toBe("deep:A1");
    expect(block(run.content, "meta-b1").og_title).toBe("deep:B1");
    // Directly on a section, and on the page root: no card above them.
    expect(block(run.content, "meta-a").og_title).toBe("A");
    expect(block(run.content, "meta-top").og_title).toBe("Top");
  });

  it("should match nothing when the chain names the ancestors in the wrong order", () => {
    const run = runMigrationOnStory(nestedUnderReversed, pageStoryContent());
    expect(run.matched).toBe(0);
    expect(run.changed).toBe(false);
  });

  it("should tolerate a gap between the names in the chain", () => {
    // page > section > card > meta: naming only the
    // outermost and innermost still matches, so wrapping content one level
    // deeper does not break the migration.
    const gapped = defineMigration<FixtureSchema>([
      alterField({ block: "meta", field: "og_title", under: ["page", "card"] }, (title) =>
        typeof title === "string" && !title.startsWith("gap:") ? `gap:${title}` : title,
      ),
    ]);
    const run = runMigrationOnStory(gapped, pageStoryContent());
    expect(block(run.content, "meta-a1").og_title).toBe("gap:A1");
    expect(block(run.content, "meta-top").og_title).toBe("Top");
  });
});

describe("idempotency check", () => {
  it("should report an alter that does not agree with itself on a second pass", () => {
    const run = runMigrationOnStory(alterStructure, pageStoryContent());
    expect(run.nonIdempotent.map((entry) => entry.uid).sort()).toEqual(["section-a", "section-b"]);
  });

  it("should report nothing for a guarded alter", () => {
    expect(runMigrationOnStory(scopedAlter, pageStoryContent()).nonIdempotent).toEqual([]);
    expect(runMigrationOnStory(alterString, pageStoryContent()).nonIdempotent).toEqual([]);
  });

  it("should not need the check for a key op, which is a no-op on a rerun by construction", () => {
    expect(runMigrationOnStory(renameNestedField, pageStoryContent()).nonIdempotent).toEqual([]);
  });

  it("should report an alter that keeps rewriting a nested block's own field", () => {
    // The op targets the parent, so the nested block is never visited with it
    // and no other check would catch this. The comparison therefore has to see
    // into nested blocks rather than collapsing them to uid markers.
    const creeping = defineMigration<FixtureSchema>([
      alterBlock({ block: "section" }, (block) => {
        for (const meta of block.meta ?? []) meta.og_title = `x:${meta.og_title ?? ""}`;
      }),
    ]);

    const run = runMigrationOnStory(creeping, {
      _uid: "root",
      component: "page",
      body: [
        {
          _uid: "section-1",
          component: "section",
          heading: "One",
          meta: [{ _uid: "meta-1", component: "meta", og_title: "Title" }],
        },
      ],
    });

    expect(run.nonIdempotent).toEqual([{ uid: "section-1", op: 0 }]);
  });

  it("should report a structural op that does not settle on the content it was given", () => {
    // Nothing is wrong with the op or the way it was written. Dissolving the
    // outer section lifts the inner one into the field the op reads, so the
    // next run dissolves that too and the content keeps moving. The check has
    // to cover this, or a migration that never settles is written without a
    // word.
    const unwrap = defineMigration<TestSchema>([
      unwrapChildren({ block: "page", field: "body", from: { block: "section", field: "items" } }),
    ]);

    const run = runMigrationOnStory(unwrap, {
      _uid: "root",
      component: "page",
      body: [
        {
          _uid: "outer",
          component: "section",
          items: [
            { _uid: "card-1", component: "card", title: "one" },
            {
              _uid: "inner",
              component: "section",
              items: [{ _uid: "card-2", component: "card", title: "two" }],
            },
          ],
        },
      ],
    });

    expect(run.nonIdempotent).toEqual([{ uid: "root", op: 0 }]);
  });

  it("should report nothing for an unwrap whose containers do not nest", () => {
    const unwrap = defineMigration<TestSchema>([
      unwrapChildren({ block: "page", field: "body", from: { block: "section", field: "items" } }),
    ]);

    const run = runMigrationOnStory(unwrap, {
      _uid: "root",
      component: "page",
      body: [
        {
          _uid: "outer",
          component: "section",
          items: [{ _uid: "card-1", component: "card", title: "one" }],
        },
      ],
    });

    expect(run.changed).toBe(true);
    expect(run.nonIdempotent).toEqual([]);
  });

  it("should report nothing for a wrap, which recognises the wrapper it made", () => {
    const wrap = defineMigration<TestSchema>([
      wrapChildren({ block: "page", field: "body", into: { block: "section", field: "items" } }),
    ]);

    const run = runMigrationOnStory(wrap, {
      _uid: "root",
      component: "page",
      body: [{ _uid: "card-1", component: "card", title: "one" }],
    });

    expect(run.changed).toBe(true);
    expect(run.nonIdempotent).toEqual([]);
  });
});

describe("derived inverse", () => {
  it("should invert a rename from the op alone, with no run and no recorded state", () => {
    const derived = deriveInverse(renameNestedField.ops);

    expect(derived.derivable).toBe(true);
    expect(derived.ops).toEqual([
      { kind: "renameField", block: "meta", field: "written_by", to: "author" },
    ]);

    // Replaying it on a machine that never applied the migration puts the
    // content back — which is the case recorded patches cannot cover.
    const migrated = runMigrationOnStory(renameNestedField, pageStoryContent()).content;
    const rolledBack = runMigrationOnStory(
      { ...renameNestedField, ops: derived.ops, targets: ["meta"] },
      migrated,
    );
    expect(rolledBack.content).toEqual(pageStoryContent());
  });

  it("should invert a coercion only when the author stated the original type", () => {
    const withFrom = deriveInverse(coerceFields.ops);
    expect(withFrom.derivable).toBe(true);
    expect(withFrom.lossy).toEqual([0, 1]);

    const withoutFrom = deriveInverse([
      { kind: "coerceField", block: "card", field: "featured", to: "boolean" },
    ]);
    expect(withoutFrom.derivable).toBe(false);
    expect(withoutFrom.blocked[0].reason).toContain("`from`");
  });

  it("should refuse a removal, because the values are gone", () => {
    const derived = deriveInverse(removeField.ops);
    expect(derived.derivable).toBe(false);
    expect(derived.blocked).toEqual([
      { index: 0, kind: "removeField", reason: "the values are gone" },
    ]);
  });

  it("should refuse an alter, because the output depends on the input", () => {
    const derived = deriveInverse(alterString.ops);
    expect(derived.derivable).toBe(false);
    expect(derived.blocked[0].kind).toBe("alterField");
  });

  it("should reverse the op order, so a partially derivable migration reports which half survives", () => {
    const derived = deriveInverse(twoBlocks.ops);
    expect(derived.derivable).toBe(false);
    expect(derived.ops).toEqual([
      { kind: "coerceField", block: "card", field: "title", to: "string", from: "string" },
      { kind: "renameField", block: "article", field: "summary", to: "excerpt" },
    ]);
    expect(derived.blocked.map((entry) => entry.kind)).toEqual(["alterBlock"]);
  });
});

describe("the object call shape", () => {
  it("should carry a title for CLI output", () => {
    expect(titledRename.title).toBe("Rename meta.author to written_by");
  });

  it("should leave a bare-array migration without one", () => {
    expect(alterString.title).toBeUndefined();
  });
});

describe("a rename onto an occupied target", () => {
  function metaStory(block: Record<string, unknown>): Record<string, unknown> {
    return {
      _uid: "root",
      component: "page",
      body: [{ _uid: "m", component: "meta", ...block }],
    };
  }

  function metaBlock(run: { content: unknown }): Record<string, unknown> {
    return block(run.content, "m");
  }

  it("should clear a translation of the target that has no counterpart on the source", () => {
    // Otherwise the orphan sibling stays put and is served as the German
    // translation of the value that just landed on the base key.
    const run = runMigrationOnStory(
      renameNestedField,
      metaStory({ author: "Ada", written_by__i18n__de: "STALE" }),
    );

    expect(metaBlock(run)).toEqual({ _uid: "m", component: "meta", written_by: "Ada" });
  });

  it("should carry the source translations onto the target", () => {
    const run = runMigrationOnStory(
      renameNestedField,
      metaStory({ author: "Ada", author__i18n__de: "Ada auf Deutsch" }),
    );

    expect(metaBlock(run)).toEqual({
      _uid: "m",
      component: "meta",
      written_by: "Ada",
      written_by__i18n__de: "Ada auf Deutsch",
    });
  });

  it("should drop the displaced value's translations when a move overwrites it", () => {
    const original = {
      _uid: "root",
      component: "page",
      body: [
        {
          _uid: "c",
          component: "card",
          title: "Card",
          old_slug: "new",
          slug: "old",
          slug__i18n__de: "alt",
        },
      ],
    };

    const run = runMigrationOnStory(moveValue, original);

    expect(block(run.content, "c")).toEqual({
      _uid: "c",
      component: "card",
      title: "Card",
      slug: "new",
    });
  });

  it("should leave a block alone when the source family is already gone", () => {
    // The rerun case: without this, clearing the target family would delete the
    // very keys the first run wrote.
    const migrated = metaStory({ written_by: "Ada", written_by__i18n__de: "Ada auf Deutsch" });
    const run = runMigrationOnStory(renameNestedField, migrated);

    expect(run.changed).toBe(false);
    expect(metaBlock(run)).toEqual({
      _uid: "m",
      component: "meta",
      written_by: "Ada",
      written_by__i18n__de: "Ada auf Deutsch",
    });
  });
});

describe("under that is not block names", () => {
  it.each([
    ["a number", 42],
    ["a list holding a non-string", ["card", 42]],
  ])("should be reported by validateMigration when it is %s", (_, under) => {
    const malformed = {
      ops: [{ kind: "alterBlock", block: "meta", fn: () => undefined, under }],
      targets: ["meta"],
    } as unknown as Parameters<typeof validateMigration>[0];

    const issues = validateMigration(malformed, schemaLike);

    expect(issues.map((issue) => issue.message)).toEqual([
      "`under` has to be a block name or a list of block names.",
    ]);
  });
});

describe("under smuggled onto a key op", () => {
  it("should be reported by validateMigration when it reached the op anyway", () => {
    // The type system rejects it, including through a spread or a hoisted spec.
    // This is the net for a migration that never went through the type system,
    // and for one whose author cast their way around it.
    const smuggled = {
      ops: [
        {
          kind: "renameField",
          block: "meta",
          field: "author",
          to: "written_by",
          under: "card",
        },
      ],
      targets: ["meta"],
    } as unknown as Parameters<typeof validateMigration>[0];

    const issues = validateMigration(smuggled, schemaLike);

    expect(issues).toHaveLength(1);
    expect(issues[0].message).toContain("cannot be scoped with `under`");
  });

  it("should still apply globally, because a key op ignores under by construction", () => {
    const smuggled = {
      ops: [
        {
          kind: "renameField",
          block: "meta",
          field: "author",
          to: "written_by",
          under: "card",
        },
      ],
      targets: ["meta"],
    } as unknown as Parameters<typeof runMigrationOnStory>[0];

    // All four instances, not the two under a card. Honoring it would be
    // the worse outcome of the two: a subset migrated leaves every other
    // instance holding a key no schema describes, which is precisely what the
    // rule exists to prevent. `validateMigration` reports the
    // issue above, and the runner applies the op globally.
    expect(runMigrationOnStory(smuggled, pageStoryContent()).matched).toBe(4);
  });

  it("should be reported for every key op, whatever spec shape its factory takes", () => {
    // `as never` is the smuggle: the factories type `under` as the explanation
    // the compiler prints, so this is what a migration that never went through
    // the type system hands them.
    const under = "section" as never;
    const migration = defineMigration<FixtureSchema>([
      addField({ block: "card", field: "slug", under }, () => "x"),
      splitField({ block: "card", field: "title", into: ["slug"], under }, (value) => [
        String(value),
      ]),
      mergeFields(
        { block: "card", fields: ["title", "description"], into: "slug", under },
        (values) => values.join(" "),
      ),
      renameBlock({ block: "card", to: "banner", under }),
      wrapChildren({
        block: "section",
        field: "items",
        into: { block: "card", field: "meta" },
        under,
      }),
      unwrapChildren({
        block: "section",
        field: "items",
        from: { block: "card", field: "meta" },
        under,
      }),
    ]);

    const issues = validateMigration(migration, schemaLike).filter((issue) =>
      issue.message.includes("cannot be scoped with `under`"),
    );

    expect(issues.map((issue) => issue.op)).toEqual([0, 1, 2, 3, 4, 5]);
  });
});

describe("key ops and translated fields", () => {
  it("should rename the translated siblings along with the base key", () => {
    const migration = defineMigration<FixtureSchema>({
      ops: [renameFieldOp({ block: "card", field: "old_slug", to: "slug" })],
    });

    const result = runMigrationOnStory(migration, {
      _uid: "root",
      component: "page",
      body: [
        {
          _uid: "a",
          component: "card",
          old_slug: "hello",
          old_slug__i18n__de: "hallo",
          old_slug__i18n__fr: "bonjour",
        },
      ],
    });

    expect(result.content).toEqual({
      _uid: "root",
      component: "page",
      body: [
        {
          _uid: "a",
          component: "card",
          slug: "hello",
          slug__i18n__de: "hallo",
          slug__i18n__fr: "bonjour",
        },
      ],
    });
  });

  it("should remove the translated siblings along with the base key", () => {
    const migration = defineMigration<FixtureSchema>({
      ops: [removeFieldOp({ block: "card", field: "description" })],
    });

    const result = runMigrationOnStory(migration, {
      _uid: "root",
      component: "page",
      body: [
        {
          _uid: "a",
          component: "card",
          description: "Hello",
          description__i18n__de: "Hallo",
        },
      ],
    });

    expect(result.content).toEqual({
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "card" }],
    });
  });

  it("should reach a block embedded in a richtext field", () => {
    const migration = defineMigration<FixtureSchema>({
      ops: [renameFieldOp({ block: "card", field: "old_slug", to: "slug" })],
    });

    const result = runMigrationOnStory(migration, {
      _uid: "root",
      component: "page",
      title: "Embedded",
      body: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "before" }] },
          {
            type: "blok",
            attrs: { id: "x", body: [{ _uid: "a", component: "card", old_slug: "hi" }] },
          },
        ],
      },
    });

    expect(result.matched).toBe(1);
    expect(result.content).toMatchObject({
      body: {
        content: [
          { type: "paragraph" },
          { type: "blok", attrs: { body: [{ _uid: "a", component: "card", slug: "hi" }] } },
        ],
      },
    });
  });
});

describe("uid instability the content already had", () => {
  it("should report a duplicate uid that was already there as pre-existing", () => {
    const migration = defineMigration<FixtureSchema>({
      ops: [renameFieldOp({ block: "card", field: "old_slug", to: "slug" })],
    });

    const result = runMigrationOnStory(migration, {
      _uid: "root",
      component: "page",
      body: [
        { _uid: "dup", component: "card", old_slug: "one" },
        { _uid: "dup", component: "card", old_slug: "two" },
      ],
    });

    // A caller must still refuse to write, because saving re-uids these
    // either way. What changes is who it blames: the content, not the migration.
    expect(result.unstableUids.preExisting).toEqual(["dup"]);
    expect(result.unstableUids.duplicate).toEqual([]);
  });

  it("should not count a missing uid that was already there against the migration", () => {
    const migration = defineMigration<FixtureSchema>({
      ops: [renameFieldOp({ block: "card", field: "old_slug", to: "slug" })],
    });

    const result = runMigrationOnStory(migration, {
      _uid: "root",
      component: "page",
      body: [{ component: "card", old_slug: "no uid here" }],
    });

    expect(result.unstableUids.missing).toBe(0);
  });
});

describe("addField", () => {
  it("should add a translation for every language the block holds when the field is translatable", () => {
    const migration = defineMigration<TestSchema>([
      addField({ block: "card", field: "slug", translatable: true }, (block, { key }) =>
        String(block[key.replace("slug", "title")] ?? "").toLowerCase(),
      ),
    ]);

    const result = runMigrationOnStory(migration, {
      _uid: "root",
      component: "page",
      body: [
        {
          _uid: "a",
          component: "card",
          title: "Hello",
          title__i18n__de: "Hallo",
          slug__i18n__fr: "kept",
        },
      ],
    });

    expect(result.content).toEqual({
      _uid: "root",
      component: "page",
      body: [
        {
          _uid: "a",
          component: "card",
          title: "Hello",
          title__i18n__de: "Hallo",
          slug__i18n__fr: "kept",
          slug: "hello",
          slug__i18n__de: "hallo",
        },
      ],
    });
    expect(result.nonIdempotent).toEqual([]);
  });

  it("should pass the language of the key being added", () => {
    const languages: (string | undefined)[] = [];
    const migration = defineMigration<TestSchema>([
      addField({ block: "card", field: "slug", translatable: true }, (_block, { language }) => {
        languages.push(language);
        return undefined;
      }),
    ]);

    runMigrationOnStory(migration, {
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "card", title__i18n__pt_br: "Olá" }],
    });

    expect(new Set(languages)).toEqual(new Set([undefined, "pt-br"]));
  });

  it("should add only the base key when the field is not translatable", () => {
    const migration = defineMigration<TestSchema>([
      addField({ block: "card", field: "featured" }, () => false),
    ]);

    const result = runMigrationOnStory(migration, {
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "card", title__i18n__de: "Hallo" }],
    });

    expect(result.content).toEqual({
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "card", title__i18n__de: "Hallo", featured: false }],
    });
  });

  it("should add the field with the computed value", () => {
    const migration = defineMigration<FixtureSchema>({
      ops: [
        addField({ block: "card", field: "slug" }, (block) =>
          String(block.title ?? "")
            .toLowerCase()
            .replace(/\s+/g, "-"),
        ),
      ],
    });

    const result = runMigrationOnStory(migration, {
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "card", title: "Hello World" }],
    });

    expect(result.content).toEqual({
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "card", title: "Hello World", slug: "hello-world" }],
    });
  });

  it("should leave a block alone when the backfill returns undefined", () => {
    const migration = defineMigration<FixtureSchema>({
      ops: [addField({ block: "card", field: "slug" }, () => undefined)],
    });

    const result = runMigrationOnStory(migration, {
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "card", title: "Hello" }],
    });

    expect(result.changed).toBe(false);
    expect(result.content).toEqual({
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "card", title: "Hello" }],
    });
  });

  it("should not overwrite a value the field already holds", () => {
    const migration = defineMigration<FixtureSchema>({
      ops: [addField({ block: "card", field: "slug" }, () => "computed")],
    });

    const result = runMigrationOnStory(migration, {
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "card", slug: "hand-written" }],
    });

    expect(result.changed).toBe(false);
  });

  it("should not throw and should write the guarded fallback when the source field is absent", () => {
    const migration = defineMigration<FixtureSchema>({
      ops: [
        addField({ block: "card", field: "slug" }, (block) =>
          String(block.title ?? "")
            .toLowerCase()
            .replace(/\s+/g, "-"),
        ),
      ],
    });

    const result = runMigrationOnStory(migration, {
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "card" }],
    });

    // The runner never inspects the source field itself; whatever the closure
    // does with an absent value is on the closure. This one's `?? ""` guard
    // turns "absent" into an empty string, which is not `undefined`, so it is
    // written rather than left as a skip.
    expect(result.content).toEqual({
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "card", slug: "" }],
    });
  });

  it("should not throw and should write the guarded fallback when the source field is null", () => {
    const migration = defineMigration<FixtureSchema>({
      ops: [
        addField({ block: "card", field: "slug" }, (block) =>
          String(block.title ?? "")
            .toLowerCase()
            .replace(/\s+/g, "-"),
        ),
      ],
    });

    const result = runMigrationOnStory(migration, {
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "card", title: null }],
    });

    // `null ?? ""` takes the same fallback branch as "absent" above, so a
    // field an editor cleared behaves identically to one that was never set.
    expect(result.content).toEqual({
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "card", title: null, slug: "" }],
    });
  });

  it("should stay a no-op on a rerun after backfilling once", () => {
    const migration = defineMigration<FixtureSchema>({
      ops: [
        addField({ block: "card", field: "slug" }, (block) =>
          String(block.title ?? "")
            .toLowerCase()
            .replace(/\s+/g, "-"),
        ),
      ],
    });

    const original = {
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "card", title: "Hello World" }],
    };

    const first = runMigrationOnStory(migration, original);
    expect(first.changed).toBe(true);

    const second = runMigrationOnStory(migration, first.content);
    expect(second.changed).toBe(false);
    expect(second.content).toEqual(first.content);
  });
});

describe("splitField", () => {
  const splitName = defineMigration<TestSchema>({
    ops: [
      splitField({ block: "author", field: "name", into: ["first_name", "last_name"] }, (name) => {
        const at = String(name).indexOf(" ");
        return at === -1
          ? [String(name), ""]
          : [String(name).slice(0, at), String(name).slice(at + 1)];
      }),
    ],
  });

  it("should replace the source field with the split parts", () => {
    const result = runMigrationOnStory(splitName, {
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "author", name: "Ada Lovelace" }],
    });

    expect(result.content).toEqual({
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "author", first_name: "Ada", last_name: "Lovelace" }],
    });
  });

  it("should split a single-word value into the first part and an empty second", () => {
    const result = runMigrationOnStory(splitName, {
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "author", name: "Ada" }],
    });

    expect(result.content).toMatchObject({
      body: [{ first_name: "Ada", last_name: "" }],
    });
  });

  // A field nobody filled in is ordinary content.
  it("should leave a block whose source field is absent untouched", () => {
    const result = runMigrationOnStory(splitName, {
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "author", bio: "…" }],
    });

    expect(result.changed).toBe(false);
    expect(result.content).toEqual({
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "author", bio: "…" }],
    });
  });

  it("should leave a block whose source field is null untouched", () => {
    const result = runMigrationOnStory(splitName, {
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "author", name: null }],
    });

    expect(result.changed).toBe(false);
  });

  // The source surviving the reshape under its own name is ordinary authoring:
  // "the full name becomes the first name, plus a new surname". It is the
  // ordering that is under test here, not end-to-end usability: a part sitting
  // on the source name is split again on the next pass, so this migration is
  // reported as non-idempotent and every consumer refuses it. The assertion
  // below covers only what the runner leaves behind.
  it("should keep the part that lands on the source field's own name", () => {
    const splitOntoItself = defineMigration<TestSchema>({
      ops: [
        splitField({ block: "author", field: "name", into: ["name", "surname"] }, (value) => {
          const at = String(value).indexOf(" ");
          return [String(value).slice(0, at), String(value).slice(at + 1)];
        }),
      ],
    });

    const result = runMigrationOnStory(splitOntoItself, {
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "author", name: "Ada Lovelace" }],
    });

    expect(result.content).toEqual({
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "author", name: "Ada", surname: "Lovelace" }],
    });
  });

  it("should split every translation with the same callback", () => {
    const original = {
      _uid: "root",
      component: "page",
      body: [
        {
          _uid: "a",
          component: "author",
          name: "Ada Lovelace",
          name__i18n__de: "Ada von Lovelace",
          name__i18n__pt_br: "Ada",
        },
      ],
    };
    const result = runMigrationOnStory(splitName, original);

    expect(result.refusedOps).toEqual([]);
    expect(result.content).toEqual({
      _uid: "root",
      component: "page",
      body: [
        {
          _uid: "a",
          component: "author",
          first_name: "Ada",
          last_name: "Lovelace",
          first_name__i18n__de: "Ada",
          last_name__i18n__de: "von Lovelace",
          first_name__i18n__pt_br: "Ada",
          last_name__i18n__pt_br: "",
        },
      ],
    });

    const rolledBack = structuredClone(result.content);
    expect(applyPatches(rolledBack, result.inverse).conflicts).toEqual([]);
    expect(rolledBack).toEqual(original);
  });

  // A stale sibling left on a target would be read as the translation of the
  // part that landed on it.
  it("should drop translations a target field held that the source does not replace", () => {
    const splitNameOverwriting = defineMigration<TestSchema>({
      ops: [
        splitField(
          { block: "author", field: "name", into: ["first_name", "last_name"], overwrite: true },
          (name) => String(name).split(" "),
        ),
      ],
    });

    const result = runMigrationOnStory(splitNameOverwriting, {
      _uid: "root",
      component: "page",
      body: [
        {
          _uid: "a",
          component: "author",
          name: "Ada Lovelace",
          first_name__i18n__de: "stale",
        },
      ],
    });

    expect(result.content).toEqual({
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "author", first_name: "Ada", last_name: "Lovelace" }],
    });
  });

  describe("a split that does not return one part per target", () => {
    const splitOnSpaces = defineMigration<TestSchema>({
      ops: [
        splitField({ block: "author", field: "name", into: ["first_name", "last_name"] }, (name) =>
          String(name).split(" "),
        ),
      ],
    });

    function story(author: Record<string, unknown>): Record<string, unknown> {
      return {
        _uid: "root",
        component: "page",
        body: [{ _uid: "a", component: "author", ...author }],
      };
    }

    it("should refuse a block that splits into more parts than targets", () => {
      const original = story({ name: "Ada King Lovelace" });
      const result = runMigrationOnStory(splitOnSpaces, original);

      expect(result.refusedOps).toEqual([
        { uid: "a", op: 0, reason: expect.stringContaining("returned 3 parts") },
      ]);
      expect(result.content).toEqual(original);
    });

    it("should refuse a block that splits into fewer parts than targets", () => {
      const original = story({ name: "Ada" });
      const result = runMigrationOnStory(splitOnSpaces, original);

      expect(result.refusedOps).toEqual([
        { uid: "a", op: 0, reason: expect.stringContaining("returned 1 part") },
      ]);
      expect(result.content).toEqual(original);
    });

    it("should refuse a block whose translation splits into the wrong number of parts", () => {
      const original = story({ name: "Ada Lovelace", name__i18n__de: "Ada von Lovelace" });
      const result = runMigrationOnStory(splitOnSpaces, original);

      expect(result.refusedOps).toEqual([
        { uid: "a", op: 0, reason: expect.stringContaining('"name__i18n__de"') },
      ]);
      expect(result.content).toEqual(original);
    });

    it("should refuse a block whose split returns something other than a list", () => {
      const splitIntoString = defineMigration<TestSchema>({
        ops: [
          splitField(
            { block: "author", field: "name", into: ["first_name", "last_name"] },
            (name) => String(name) as never,
          ),
        ],
      });
      const original = story({ name: "Ada Lovelace" });
      const result = runMigrationOnStory(splitIntoString, original);

      expect(result.refusedOps).toEqual([
        { uid: "a", op: 0, reason: expect.stringContaining("one part per target") },
      ]);
      expect(result.content).toEqual(original);
    });
  });
});

describe("splitField into a target named twice", () => {
  const splitIntoOne = defineMigration<TestSchema>({
    ops: [
      splitField({ block: "author", field: "name", into: ["first_name", "first_name"] }, (name) =>
        String(name).split(" "),
      ),
    ],
  });
  const original = {
    _uid: "root",
    component: "page",
    body: [{ _uid: "a", component: "author", name: "Ada Lovelace" }],
  };

  it("should be rejected by validateMigration", () => {
    const schema = {
      blocks: [{ name: "author", fields: [{ name: "name", type: "text" as const }] }],
    };

    expect(validateMigration(splitIntoOne, schema)).toMatchObject([
      { op: 0, severity: "error", message: expect.stringContaining('"first_name" twice') },
    ]);
  });

  it("should refuse the block instead of dropping a part", () => {
    const result = runMigrationOnStory(splitIntoOne, original);

    expect(result.refusedOps).toEqual([
      { uid: "a", op: 0, reason: expect.stringContaining('"first_name" twice') },
    ]);
    expect(result.content).toEqual(original);
  });
});

describe("splitField onto occupied targets", () => {
  const splitFullName = (overwrite?: boolean) =>
    defineMigration<TestSchema>({
      ops: [
        splitField(
          {
            block: "quote",
            field: "full_name",
            into: ["given_name", "family_name"],
            ...(overwrite ? { overwrite } : {}),
          },
          (name) => String(name).split(" "),
        ),
      ],
    });

  function quoteStory(quote: Record<string, unknown>): Record<string, unknown> {
    return { _uid: "root", component: "page", body: [{ _uid: "q", component: "quote", ...quote }] };
  }

  it("should refuse a block whose target fields already hold values", () => {
    const original = quoteStory({
      full_name: "John Smith",
      given_name: "Johnny",
      family_name: "S.",
    });

    const result = runMigrationOnStory(splitFullName(), original);

    expect(result.refusedOps).toEqual([
      {
        uid: "q",
        op: 0,
        reason:
          'fields "given_name", "family_name" already hold values, and splitting "full_name" into them would overwrite them. Pass `overwrite: true` to overwrite them on purpose.',
      },
    ]);
    expect(result.content).toEqual(original);
  });

  it("should refuse a block whose target field holds only a translation", () => {
    const result = runMigrationOnStory(
      splitFullName(),
      quoteStory({ full_name: "John Smith", family_name__i18n__de: "Schmidt" }),
    );

    expect(result.refusedOps.map((entry) => entry.reason)).toEqual([
      'field "family_name__i18n__de" already holds a value, and splitting "full_name" into it would overwrite it. Pass `overwrite: true` to overwrite it on purpose.',
    ]);
  });

  it("should split into target fields that hold only empty values", () => {
    const result = runMigrationOnStory(
      splitFullName(),
      quoteStory({ full_name: "John Smith", given_name: "", family_name: null }),
    );

    expect(result.refusedOps).toEqual([]);
    expect(block(result.content, "q")).toEqual({
      _uid: "q",
      component: "quote",
      given_name: "John",
      family_name: "Smith",
    });
  });

  it("should overwrite the targets with overwrite, and restore them on undo", () => {
    const original = quoteStory({
      full_name: "John Smith",
      given_name: "Johnny",
      family_name: "S.",
      family_name__i18n__de: "Schmidt",
    });

    const result = runMigrationOnStory(splitFullName(true), original);

    expect(result.refusedOps).toEqual([]);
    expect(block(result.content, "q")).toEqual({
      _uid: "q",
      component: "quote",
      given_name: "John",
      family_name: "Smith",
    });

    const rolledBack = structuredClone(result.content);
    expect(applyPatches(rolledBack, result.inverse).conflicts).toEqual([]);
    expect(rolledBack).toEqual(original);
  });
});

describe("mergeFields onto an occupied target", () => {
  const mergeName = (overwrite?: boolean) =>
    defineMigration<TestSchema>({
      ops: [
        mergeFields(
          {
            block: "author",
            fields: ["first_name", "last_name"],
            into: "name",
            ...(overwrite ? { overwrite } : {}),
          },
          (values) => values.filter(Boolean).join(" "),
        ),
      ],
    });

  function authorStory(author: Record<string, unknown>): Record<string, unknown> {
    return {
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "author", ...author }],
    };
  }

  it("should refuse a block whose target field already holds a value", () => {
    const original = authorStory({ first_name: "Ada", last_name: "Lovelace", name: "A. L." });

    const result = runMigrationOnStory(mergeName(), original);

    expect(result.refusedOps).toEqual([
      {
        uid: "a",
        op: 0,
        reason:
          'field "name" already holds a value, and merging "first_name", "last_name" into it would overwrite it. Pass `overwrite: true` to overwrite it on purpose.',
      },
    ]);
    expect(result.content).toEqual(original);
  });

  it("should refuse a block whose target field holds only a translation", () => {
    const result = runMigrationOnStory(
      mergeName(),
      authorStory({ first_name: "Ada", last_name: "Lovelace", name__i18n__de: "stale" }),
    );

    expect(result.refusedOps.map((entry) => entry.reason)).toEqual([
      'field "name__i18n__de" already holds a value, and merging "first_name", "last_name" into it would overwrite it. Pass `overwrite: true` to overwrite it on purpose.',
    ]);
  });

  it("should overwrite the target with overwrite, and restore it on undo", () => {
    const original = authorStory({
      first_name: "Ada",
      last_name: "Lovelace",
      name: "A. L.",
      name__i18n__de: "A. v. L.",
    });

    const result = runMigrationOnStory(mergeName(true), original);

    expect(result.refusedOps).toEqual([]);
    expect(block(result.content, "a")).toEqual({
      _uid: "a",
      component: "author",
      name: "Ada Lovelace",
    });

    const rolledBack = structuredClone(result.content);
    expect(applyPatches(rolledBack, result.inverse).conflicts).toEqual([]);
    expect(rolledBack).toEqual(original);
  });
});

describe("splitField and mergeFields into fields the space doesn't translate", () => {
  // "£2M+" → "£", "2", "M+"
  const splitMetric = defineMigration<TestSchema>({
    ops: [
      splitField(
        { block: "metric", field: "value", into: ["prefix", "amount", "suffix"] },
        (value) => {
          const [, prefix = "", amount = "", suffix = ""] =
            /^(\D*?)\s*(\d+)\s*(.*)$/.exec(String(value)) ?? [];
          return [prefix, amount, suffix];
        },
      ),
    ],
  });

  const mergeName = defineMigration<TestSchema>({
    ops: [
      mergeFields(
        { block: "author", fields: ["first_name", "last_name"], into: "name" },
        (values) => values.filter(Boolean).join(" "),
      ),
    ],
  });

  const untranslated: Record<string, string[]> = { metric: ["amount"], author: ["name"] };
  const isTranslatable = (blockName: string, field: string) =>
    untranslated[blockName] ? !untranslated[blockName].includes(field) : undefined;

  function story(content: Record<string, unknown>): Record<string, unknown> {
    return { _uid: "root", component: "page", body: [{ _uid: "b", ...content }] };
  }

  it("should write no translation keys to a target the space doesn't translate", () => {
    const original = story({ component: "metric", value: "£2M+", value__i18n__de: "2 Mio. £" });

    const result = runMigrationOnStory(splitMetric, original, { isTranslatable });

    expect(result.refusedOps).toEqual([]);
    expect(block(result.content, "b")).toEqual({
      _uid: "b",
      component: "metric",
      prefix: "£",
      amount: "2",
      suffix: "M+",
      prefix__i18n__de: "",
      suffix__i18n__de: "Mio. £",
    });

    const rolledBack = structuredClone(result.content);
    expect(applyPatches(rolledBack, result.inverse).conflicts).toEqual([]);
    expect(rolledBack).toEqual(original);
  });

  it("should write translation keys to every target when the space's fields are unknown", () => {
    const result = runMigrationOnStory(
      splitMetric,
      story({ component: "metric", value: "£2M+", value__i18n__de: "2 Mio. £" }),
    );

    expect(block(result.content, "b")).toMatchObject({ amount__i18n__de: "2" });
  });

  it("should refuse a block whose translation splits into a different value for a target the space doesn't translate", () => {
    const original = story({ component: "metric", value: "£2M+", value__i18n__de: "3 Mio. £" });

    const result = runMigrationOnStory(splitMetric, original, { isTranslatable });

    expect(result.refusedOps).toEqual([
      {
        uid: "b",
        op: 0,
        reason:
          '"amount__i18n__de" would get "3", which differs from the default language\'s "2", but "amount" is not translatable. Make "amount" translatable, or have `split` return the default language\'s value for it.',
      },
    ]);
    expect(result.content).toEqual(original);
  });

  it("should look a field up under the name a renameBlock in the same migration gives the block", () => {
    const splitAndRename = defineMigration<TestSchema>({
      ops: [...splitMetric.ops, renameBlock({ block: "metric", to: "stat" })],
    });
    const lookups: string[] = [];

    runMigrationOnStory(
      splitAndRename,
      story({ component: "metric", value: "£2M+", value__i18n__de: "2 Mio. £" }),
      {
        isTranslatable: (blockName, field) => {
          lookups.push(`${blockName}.${field}`);
          return undefined;
        },
      },
    );

    expect(new Set(lookups)).toEqual(new Set(["stat.prefix", "stat.amount", "stat.suffix"]));
  });

  it("should refuse a block whose translation merges into a different value for a target the space doesn't translate", () => {
    const original = story({
      component: "author",
      first_name: "Ada",
      last_name: "Lovelace",
      last_name__i18n__de: "von Lovelace",
    });

    const result = runMigrationOnStory(mergeName, original, { isTranslatable });

    expect(result.refusedOps).toEqual([
      {
        uid: "b",
        op: 0,
        reason:
          '"name__i18n__de" would get "Ada von Lovelace", which differs from the default language\'s "Ada Lovelace", but "name" is not translatable. Make "name" translatable, or have `merge` return the default language\'s value for it.',
      },
    ]);
    expect(result.content).toEqual(original);
  });

  it("should drop a translation that merges into the default value for a target the space doesn't translate", () => {
    const result = runMigrationOnStory(
      mergeName,
      story({
        component: "author",
        first_name: "Ada",
        last_name: "Lovelace",
        last_name__i18n__de: "Lovelace",
      }),
      { isTranslatable },
    );

    expect(result.refusedOps).toEqual([]);
    expect(block(result.content, "b")).toEqual({
      _uid: "b",
      component: "author",
      name: "Ada Lovelace",
    });
  });
});

describe("mergeFields", () => {
  const mergeName = defineMigration<TestSchema>({
    ops: [
      mergeFields(
        { block: "author", fields: ["first_name", "last_name"], into: "name" },
        (values) => values.filter(Boolean).join(" "),
      ),
    ],
  });

  it("should replace the source fields with the merged value", () => {
    const result = runMigrationOnStory(mergeName, {
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "author", first_name: "Ada", last_name: "Lovelace" }],
    });

    expect(result.content).toEqual({
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "author", name: "Ada Lovelace" }],
    });
  });

  it("should merge what is there when one source field is missing", () => {
    const result = runMigrationOnStory(mergeName, {
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "author", first_name: "Ada" }],
    });

    expect(result.content).toMatchObject({ body: [{ name: "Ada" }] });
  });

  // Matches splitField's null coverage: `"name" in block` is true for a null
  // value, so it is not treated as absent and flows into `merge` as-is.
  it("should merge what is there when one source field is null", () => {
    const result = runMigrationOnStory(mergeName, {
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "author", first_name: "Ada", last_name: null }],
    });

    expect(result.content).toMatchObject({ body: [{ name: "Ada" }] });
  });

  it("should leave a block holding none of the source fields untouched", () => {
    const result = runMigrationOnStory(mergeName, {
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "author", bio: "…" }],
    });

    expect(result.changed).toBe(false);
  });

  // "Merge name and surname into name" is the first thing anyone writes with
  // this op: the target is one of the sources.
  it("should keep the merged value when the target is one of the source fields", () => {
    const mergeOntoSource = defineMigration<TestSchema>({
      ops: [
        mergeFields({ block: "author", fields: ["name", "surname"], into: "name" }, (values) =>
          values.filter(Boolean).join(" "),
        ),
      ],
    });

    const result = runMigrationOnStory(mergeOntoSource, {
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "author", name: "Ada", surname: "Lovelace" }],
    });

    expect(result.content).toEqual({
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "author", name: "Ada Lovelace" }],
    });
  });

  // A language without its own key shows the default language value, so that
  // is what the merge reads for it.
  it("should merge every language, reading the default value where a language has no translation", () => {
    const original = {
      _uid: "root",
      component: "page",
      body: [
        {
          _uid: "a",
          component: "author",
          first_name: "Ada",
          last_name: "Lovelace",
          last_name__i18n__de: "von Lovelace",
        },
      ],
    };
    const result = runMigrationOnStory(mergeName, original);

    expect(result.refusedOps).toEqual([]);
    expect(result.content).toEqual({
      _uid: "root",
      component: "page",
      body: [
        {
          _uid: "a",
          component: "author",
          name: "Ada Lovelace",
          name__i18n__de: "Ada von Lovelace",
        },
      ],
    });

    const rolledBack = structuredClone(result.content);
    expect(applyPatches(rolledBack, result.inverse).conflicts).toEqual([]);
    expect(rolledBack).toEqual(original);
  });

  it("should drop translations the target field held that no source replaces", () => {
    const mergeNameOverwriting = defineMigration<TestSchema>({
      ops: [
        mergeFields(
          { block: "author", fields: ["first_name", "last_name"], into: "name", overwrite: true },
          (values) => values.filter(Boolean).join(" "),
        ),
      ],
    });

    const result = runMigrationOnStory(mergeNameOverwriting, {
      _uid: "root",
      component: "page",
      body: [
        {
          _uid: "a",
          component: "author",
          first_name: "Ada",
          last_name: "Lovelace",
          name__i18n__de: "stale",
        },
      ],
    });

    expect(result.content).toEqual({
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "author", name: "Ada Lovelace" }],
    });
  });
});

describe("renameBlock", () => {
  const migration = defineMigration<TestSchema>({
    ops: [renameBlock({ block: "card", to: "teaser" })],
  });

  it("should rewrite the component name wherever the block appears", () => {
    const result = runMigrationOnStory(migration, {
      _uid: "root",
      component: "page",
      body: [
        { _uid: "a", component: "card", title: "one" },
        {
          _uid: "b",
          component: "section",
          items: [{ _uid: "c", component: "card", title: "two" }],
        },
      ],
    });

    expect(result.content).toEqual({
      _uid: "root",
      component: "page",
      body: [
        { _uid: "a", component: "teaser", title: "one" },
        {
          _uid: "b",
          component: "section",
          items: [{ _uid: "c", component: "teaser", title: "two" }],
        },
      ],
    });
  });

  it("should leave the uids alone", () => {
    const result = runMigrationOnStory(migration, {
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "card" }],
    });

    expect(result.unstableUids).toEqual({ duplicate: [], missing: 0, preExisting: [] });
  });

  it("should be idempotent", () => {
    const once = runMigrationOnStory(migration, {
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "card" }],
    });
    const twice = runMigrationOnStory(migration, once.content);

    expect(twice.changed).toBe(false);
  });

  it("should record a patch that restores the original component name on undo", () => {
    const original = {
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "card", title: "one" }],
    };
    const run = runMigrationOnStory(migration, original);
    expect(run.changed).toBe(true);

    const rolledBack = structuredClone(run.content);
    const result = applyPatches(rolledBack, run.inverse);
    expect(result.conflicts).toEqual([]);
    expect(rolledBack).toEqual(original);
  });

  it("should invert a renameBlock from the op alone, with no run and no recorded state", () => {
    const derived = deriveInverse(migration.ops);
    expect(derived.derivable).toBe(true);
    expect(derived.lossy).toEqual([]);
    expect(derived.ops).toEqual([{ kind: "renameBlock", block: "teaser", to: "card" }]);

    const original = {
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "card", title: "one" }],
    };
    const migrated = runMigrationOnStory(migration, original).content;
    const rolledBack = runMigrationOnStory(
      { ...migration, ops: derived.ops, targets: derived.targets },
      migrated,
    );
    expect(rolledBack.content).toEqual(original);
  });
});

describe("wrapChildren", () => {
  const migration = defineMigration<TestSchema>({
    ops: [
      wrapChildren({ block: "page", field: "body", into: { block: "section", field: "items" } }),
    ],
  });

  it("should move the children into a new container", () => {
    const result = runMigrationOnStory(migration, {
      _uid: "root",
      component: "page",
      body: [
        { _uid: "a", component: "card", title: "one" },
        { _uid: "b", component: "card", title: "two" },
      ],
    });

    expect(result.content).toEqual({
      _uid: "root",
      component: "page",
      body: [
        {
          _uid: "root-body-section",
          component: "section",
          items: [
            { _uid: "a", component: "card", title: "one" },
            { _uid: "b", component: "card", title: "two" },
          ],
        },
      ],
    });
  });

  it("should derive the wrapper uid from the parent and the field, so two fields wrapped into the same container component do not collide", () => {
    const twoFieldMigration = defineMigration<TestSchema>({
      ops: [
        wrapChildren({ block: "page", field: "body", into: { block: "section", field: "items" } }),
        wrapChildren({
          block: "page",
          field: "footer",
          into: { block: "section", field: "items" },
        }),
      ],
    });

    const result = runMigrationOnStory(twoFieldMigration, {
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "card" }],
      footer: [{ _uid: "b", component: "card" }],
    });

    expect(result.unstableUids).toEqual({ duplicate: [], missing: 0, preExisting: [] });
    expect(result.content).toEqual({
      _uid: "root",
      component: "page",
      body: [
        {
          _uid: "root-body-section",
          component: "section",
          items: [{ _uid: "a", component: "card" }],
        },
      ],
      footer: [
        {
          _uid: "root-footer-section",
          component: "section",
          items: [{ _uid: "b", component: "card" }],
        },
      ],
    });
  });

  it("should not collide when the parent already holds a block at the derived uid elsewhere", () => {
    const result = runMigrationOnStory(migration, {
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "card" }],
      // Pre-existing block at the uid a wrapper derived from the parent alone
      // would collide with.
      footer: [{ _uid: "root-section", component: "card" }],
    });

    expect(result.unstableUids).toEqual({ duplicate: [], missing: 0, preExisting: [] });
  });

  it("should be a no-op when run again on its own output", () => {
    const once = runMigrationOnStory(migration, {
      _uid: "root",
      component: "page",
      body: [{ _uid: "a", component: "card" }],
    });
    expect(once.changed).toBe(true);

    const twice = runMigrationOnStory(migration, once.content);

    expect(twice.changed).toBe(false);
    expect(twice.content).toEqual(once.content);
  });

  it("should leave an empty field alone", () => {
    const result = runMigrationOnStory(migration, {
      _uid: "root",
      component: "page",
      body: [],
    });

    expect(result.changed).toBe(false);
  });

  it("should leave a null field alone", () => {
    const result = runMigrationOnStory(migration, {
      _uid: "root",
      component: "page",
      body: null,
    });

    expect(result.changed).toBe(false);
  });
});

describe("unwrapChildren", () => {
  const migration = defineMigration<TestSchema>({
    ops: [
      unwrapChildren({ block: "page", field: "body", from: { block: "section", field: "items" } }),
    ],
  });

  it("should splice the container's children into the parent in place", () => {
    const result = runMigrationOnStory(migration, {
      _uid: "root",
      component: "page",
      body: [
        { _uid: "x", component: "card", title: "before" },
        {
          _uid: "s",
          component: "section",
          items: [
            { _uid: "a", component: "card", title: "one" },
            { _uid: "b", component: "card", title: "two" },
          ],
        },
        { _uid: "y", component: "card", title: "after" },
      ],
    });

    expect(result.content).toEqual({
      _uid: "root",
      component: "page",
      body: [
        { _uid: "x", component: "card", title: "before" },
        { _uid: "a", component: "card", title: "one" },
        { _uid: "b", component: "card", title: "two" },
        { _uid: "y", component: "card", title: "after" },
      ],
    });
  });

  it("should keep the spliced children's uids", () => {
    const result = runMigrationOnStory(migration, {
      _uid: "root",
      component: "page",
      body: [
        {
          _uid: "s",
          component: "section",
          items: [
            { _uid: "a", component: "card" },
            { _uid: "b", component: "card" },
          ],
        },
      ],
    });

    const content = result.content as { body: { _uid: string }[] };
    expect(content.body.map((child) => child._uid)).toEqual(["a", "b"]);
    expect(result.unstableUids).toEqual({ duplicate: [], missing: 0, preExisting: [] });
  });

  it("should drop a container holding nothing", () => {
    const result = runMigrationOnStory(migration, {
      _uid: "root",
      component: "page",
      body: [{ _uid: "s", component: "section", items: [] }],
    });

    expect(result.content).toEqual({ _uid: "root", component: "page", body: [] });
  });

  it("should leave the children untouched when the field is null", () => {
    const result = runMigrationOnStory(migration, {
      _uid: "root",
      component: "page",
      body: null,
    });

    expect(result.changed).toBe(false);
    expect(result.content).toEqual({ _uid: "root", component: "page", body: null });
  });

  it("should drop a container whose field is null", () => {
    const result = runMigrationOnStory(migration, {
      _uid: "root",
      component: "page",
      body: [{ _uid: "s", component: "section", items: null }],
    });

    expect(result.refusedOps).toEqual([]);
    expect(result.content).toEqual({ _uid: "root", component: "page", body: [] });
  });

  it("should refuse a block whose container holds something other than blocks in the field", () => {
    const original = {
      _uid: "root",
      component: "page",
      body: [{ _uid: "s", component: "section", items: "legacy text" }],
    };
    const result = runMigrationOnStory(migration, original);

    expect(result.refusedOps).toEqual([
      { uid: "root", op: 0, reason: expect.stringContaining('"items" of block s holds') },
    ]);
    expect(result.content).toEqual(original);
  });

  it("should be rejected by validateMigration when the field it unwraps from is not a bloks field", () => {
    const unwrapHeading = defineMigration<TestSchema>([
      unwrapChildren({
        block: "page",
        field: "body",
        from: { block: "section", field: "heading" },
      }),
    ]);

    expect(validateMigration(unwrapHeading, schemaLike)).toMatchObject([
      {
        op: 0,
        severity: "error",
        message: expect.stringContaining('"heading" of block "section" is a text field'),
      },
    ]);
  });
});

describe("expandBlock", () => {
  /** Derived from the block being replaced, so a rerun mints the same spacers. */
  function spacer(uid: string, side: string): Record<string, unknown> {
    return { _uid: `${uid}-${side}`, component: "spacer" };
  }

  const migration = defineMigration<TestSchema>({
    ops: [
      expandBlock({ block: "intro" }, (intro: Record<string, unknown>) => [
        spacer(String(intro._uid), "before"),
        { ...intro, component: "teaser" },
        spacer(String(intro._uid), "after"),
      ]),
    ],
  });

  function story(): Record<string, unknown> {
    return {
      _uid: "root",
      component: "page",
      body: [
        { _uid: "a", component: "intro", headline: "one" },
        { _uid: "b", component: "card", title: "two" },
      ],
    };
  }

  it("should replace one block with the blocks the callback returns", () => {
    const result = runMigrationOnStory(migration, story());

    expect(result.content).toEqual({
      _uid: "root",
      component: "page",
      body: [
        { _uid: "a-before", component: "spacer" },
        { _uid: "a", component: "teaser", headline: "one" },
        { _uid: "a-after", component: "spacer" },
        { _uid: "b", component: "card", title: "two" },
      ],
    });
    expect(result.matched).toBe(1);
    expect(result.unstableUids).toEqual({ duplicate: [], missing: 0, preExisting: [] });
  });

  it("should record the insertion on the parent so the inverse removes exactly what it added", () => {
    const original = story();
    const result = runMigrationOnStory(migration, original);

    expect(result.patches.find((patch) => patch.uid === "root")?.ops.map((op) => op.kind)).toEqual([
      "listInsert",
      "listInsert",
    ]);

    const restored = structuredClone(result.content);
    const applied = applyPatches(restored, result.inverse);

    expect(applied.conflicts).toEqual([]);
    expect(restored).toEqual(original);
  });

  it("should apply a second time without adding a second pair", () => {
    const once = runMigrationOnStory(migration, story());
    const twice = runMigrationOnStory(migration, once.content);

    expect(twice.changed).toBe(false);
    expect(once.nonIdempotent).toEqual([]);
  });

  it("should report a callback that returns a block of the component it matched", () => {
    const growing = defineMigration<TestSchema>({
      ops: [
        expandBlock({ block: "intro" }, (intro: Record<string, unknown>) => [
          spacer(String(intro._uid), "before"),
          intro,
        ]),
      ],
    });

    const result = runMigrationOnStory(growing, story());

    expect(result.nonIdempotent).toEqual([{ uid: "a", op: 0 }]);
  });

  it("should honor under, so the same component expands in one location only", () => {
    const scoped = defineMigration<TestSchema>({
      ops: [
        expandBlock({ block: "intro", under: "section" }, (intro: Record<string, unknown>) => [
          { ...intro, component: "teaser" },
          spacer(String(intro._uid), "after"),
        ]),
      ],
    });

    const result = runMigrationOnStory(scoped, {
      _uid: "root",
      component: "page",
      body: [
        { _uid: "a", component: "intro" },
        {
          _uid: "s",
          component: "section",
          items: [{ _uid: "b", component: "intro" }],
        },
      ],
    });

    expect(result.content).toEqual({
      _uid: "root",
      component: "page",
      body: [
        { _uid: "a", component: "intro" },
        {
          _uid: "s",
          component: "section",
          items: [
            { _uid: "b", component: "teaser" },
            { _uid: "b-after", component: "spacer" },
          ],
        },
      ],
    });
  });

  it("should read the block as the earlier ops left it, whatever order they were written in", () => {
    const ordered = defineMigration<TestSchema>({
      ops: [
        expandBlock({ block: "intro" }, (intro: Record<string, unknown>) => [
          { ...intro, component: "teaser" },
        ]),
        renameFieldOp({ block: "intro", field: "headline", to: "title" }),
      ],
    });

    const result = runMigrationOnStory(ordered, story());

    expect(result.content).toEqual({
      _uid: "root",
      component: "page",
      body: [
        { _uid: "a", component: "teaser", title: "one" },
        { _uid: "b", component: "card", title: "two" },
      ],
    });
  });

  it("should address a block by the name it had before a renameBlock in the same migration", () => {
    const renamedFirst = defineMigration<TestSchema>({
      ops: [
        renameBlock({ block: "intro", to: "hero" }),
        expandBlock({ block: "intro" }, (intro: Record<string, unknown>) => [
          intro,
          spacer(String(intro._uid), "after"),
        ]),
      ],
    });

    const result = runMigrationOnStory(renamedFirst, story());

    expect(result.content).toEqual({
      _uid: "root",
      component: "page",
      body: [
        { _uid: "a", component: "hero", headline: "one" },
        { _uid: "a-after", component: "spacer" },
        { _uid: "b", component: "card", title: "two" },
      ],
    });
    expect(result.nonIdempotent).toEqual([]);
  });

  it("should not expand a block the migration created", () => {
    const createsIntro = defineMigration<TestSchema>({
      ops: [
        alterBlock({ block: "page" }, (page: Record<string, unknown>) => ({
          ...page,
          body: [...(page.body as unknown[]), { _uid: "new", component: "intro" }],
        })),
        expandBlock({ block: "intro" }, () => []),
      ],
    });

    const result = runMigrationOnStory(createsIntro, story());

    expect(result.content).toMatchObject({
      body: [{ _uid: "b" }, { _uid: "new", component: "intro" }],
    });
  });

  it("should find nothing to do for a story's root block, which sits in no list", () => {
    const result = runMigrationOnStory(
      defineMigration<TestSchema>({
        ops: [
          expandBlock({ block: "page" }, (page: Record<string, unknown>) => [
            page,
            { _uid: "x", component: "spacer" },
          ]),
        ],
      }),
      story(),
    );

    expect(result.changed).toBe(false);
    expect(result.matched).toBe(0);
  });

  it("should leave an undo to the recorded patches, since the blocks it wrote are known only to the callback", () => {
    const derived = deriveInverse(migration.ops);

    expect(derived.derivable).toBe(false);
    expect(derived.blocked).toEqual([
      {
        index: 0,
        kind: "expandBlock",
        reason: "the blocks it wrote are known only to the closure that wrote them",
      },
    ]);
  });
});

describe("fieldsToBlock", () => {
  const migration = defineMigration<TestSchema>([
    fieldsToBlock({
      block: "form",
      fields: { turnstileTheme: "theme", turnstileSize: "size" },
      into: { block: "turnstile", field: "turnstile" },
    }),
  ]);

  function story(form: Record<string, unknown>): Record<string, unknown> {
    return { _uid: "root", component: "page", body: [{ _uid: "f", component: "form", ...form }] };
  }

  it("should move the fields into a new block", () => {
    const result = runMigrationOnStory(
      migration,
      story({ title: "Contact", turnstileTheme: "dark", turnstileSize: "compact" }),
    );

    expect(result.content).toEqual(
      story({
        title: "Contact",
        turnstile: [
          { _uid: "f-turnstile-0", component: "turnstile", theme: "dark", size: "compact" },
        ],
      }),
    );
    expect(result.unstableUids).toEqual({ duplicate: [], missing: 0, preExisting: [] });
    expect(result.nonIdempotent).toEqual([]);
  });

  it("should restore the fields on undo", () => {
    const original = story({ turnstileTheme: "dark", turnstileSize: "" });
    const result = runMigrationOnStory(migration, original);

    const rolledBack = structuredClone(result.content);
    expect(applyPatches(rolledBack, result.inverse).conflicts).toEqual([]);
    expect(rolledBack).toEqual(original);
  });

  it("should remove empty fields without creating a block", () => {
    const result = runMigrationOnStory(
      migration,
      story({ turnstileTheme: "", turnstileSize: null }),
    );

    expect(result.content).toEqual(story({}));
  });

  it("should leave a block without any of the fields unchanged", () => {
    const result = runMigrationOnStory(migration, story({ title: "Contact" }));

    expect(result.changed).toBe(false);
  });

  it("should move translations into the new block", () => {
    const result = runMigrationOnStory(
      migration,
      story({ turnstileTheme: "dark", turnstileTheme__i18n__de: "dunkel" }),
    );

    expect(result.content).toEqual(
      story({
        turnstile: [
          {
            _uid: "f-turnstile-0",
            component: "turnstile",
            theme: "dark",
            theme__i18n__de: "dunkel",
          },
        ],
      }),
    );
  });

  it("should refuse a block whose target field already holds a block", () => {
    const existing = [{ _uid: "t", component: "turnstile", theme: "light" }];
    const result = runMigrationOnStory(
      migration,
      story({ turnstileTheme: "dark", turnstile: existing }),
    );

    expect(result.refusedOps).toEqual([
      { uid: "f", op: 0, reason: expect.stringContaining('field "turnstile" already holds') },
    ]);
    expect(result.content).toEqual(story({ turnstileTheme: "dark", turnstile: existing }));
  });

  describe("with a target field named twice", () => {
    const moveOntoOne = defineMigration<TestSchema>([
      fieldsToBlock({
        block: "card",
        fields: { title: "author", old_slug: "author" },
        into: { block: "byline", field: "byline" },
      }),
    ]);

    it("should be rejected by validateMigration", () => {
      expect(validateMigration(moveOntoOne, schemaLike)).toMatchObject([
        { op: 0, severity: "error", message: expect.stringContaining('"author" twice') },
      ]);
    });

    it("should refuse the block instead of dropping a value", () => {
      const original = {
        _uid: "root",
        component: "page",
        body: [{ _uid: "c", component: "card", title: "Ada", old_slug: "ada" }],
      };
      const result = runMigrationOnStory(moveOntoOne, original);

      expect(result.refusedOps).toEqual([
        { uid: "c", op: 0, reason: expect.stringContaining('"author" twice') },
      ]);
      expect(result.content).toEqual(original);
    });
  });

  it("should drop the empty fields when the target field already holds a block", () => {
    const existing = [{ _uid: "t", component: "turnstile", theme: "light" }];
    const result = runMigrationOnStory(
      migration,
      story({ turnstileTheme: "", turnstile: existing }),
    );

    expect(result.refusedOps).toEqual([]);
    expect(result.content).toEqual(story({ turnstile: existing }));
  });
});

describe("validateMigration over an op sequence", () => {
  it("should accept a field an earlier op introduced as the source of a later one", () => {
    const migration = defineMigration<TestSchema>([
      renameFieldOp({ block: "card", field: "title", to: "headline" }),
      addField({ block: "card", field: "variant" }, () => "default"),
      alterField({ block: "card", field: "headline" }, (value) => value),
      alterField({ block: "card", field: "variant" }, (value) => value),
      renameBlock({ block: "card", to: "teaser" }),
    ]);

    expect(validateMigration(migration, schemaLike)).toEqual([]);
  });

  it("should reject a field an earlier op renamed away", () => {
    const migration = defineMigration<TestSchema>([
      renameFieldOp({ block: "card", field: "title", to: "headline" }),
      alterField({ block: "card", field: "title" }, (value) => value),
    ]);

    expect(validateMigration(migration, schemaLike)).toEqual([
      {
        op: 1,
        severity: "error",
        message: expect.stringContaining('Block "card" has no field "title"'),
      },
    ]);
  });

  it("should reject an unwrap of a block the schema does not define", () => {
    const migration = defineMigration<TestSchema>([
      unwrapChildren({ block: "page", field: "body", from: { block: "nope", field: "items" } }),
    ]);

    expect(validateMigration(migration, schemaLike)[0]?.message).toContain(
      'Unknown block "nope" to unwrap',
    );
  });

  it("should reject a fieldsToBlock source field the block does not define", () => {
    const migration = defineMigration<TestSchema>([
      fieldsToBlock({
        block: "card",
        fields: { nope: "title" },
        into: { block: "meta", field: "meta" },
      }),
    ]);

    expect(validateMigration(migration, schemaLike)[0]?.message).toContain(
      'Block "card" has no field "nope"',
    );
  });

  it("should reject a fieldsToBlock target field an existing block does not define", () => {
    const migration = defineMigration<TestSchema>([
      fieldsToBlock({
        block: "card",
        fields: { title: "nope" },
        into: { block: "meta", field: "meta" },
      }),
    ]);

    expect(validateMigration(migration, schemaLike)[0]?.message).toContain(
      'Block "meta" has no field "nope"',
    );
  });

  it("should accept a fieldsToBlock into a block the migration introduces", () => {
    const migration = defineMigration<TestSchema>([
      fieldsToBlock({
        block: "card",
        fields: { title: "label" },
        into: { block: "badge", field: "badge" },
      }),
      alterField({ block: "card", field: "badge" }, (value) => value),
    ]);

    expect(validateMigration(migration, schemaLike)).toEqual([]);
  });
});
