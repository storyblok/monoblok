import { describe, expect, it } from "vitest";
import { applyMigration, settleRun, type StoryForMigration } from "./apply-migration";
import { defineMigration, type MigrationOps } from "./define-migration";
import {
  addField,
  alterBlock,
  alterField,
  expandBlock,
  mergeFields,
  renameBlock,
  renameField,
  reorderField,
  splitField,
} from "./ops";
import type { SchemaShape } from "./types";

const migration = defineMigration([renameField({ block: "card", field: "title", to: "headline" })]);

const stories: StoryForMigration[] = [
  {
    id: 1,
    slug: "home",
    content: {
      _uid: "r1",
      component: "page",
      body: [{ _uid: "a", component: "card", title: "Hi" }],
    },
  },
  { id: 2, slug: "about", content: { _uid: "r2", component: "page", body: [] } },
];

describe("applyMigration", () => {
  it("should collect a write for every story the migration changed and none for the rest", () => {
    const outcome = applyMigration({
      migration,
      id: "0001-rename",
      space: "12345",
      stories,
    });

    expect(outcome.writes).toHaveLength(1);
    expect(outcome.writes[0].story.slug).toBe("home");
    expect(outcome.writes[0].content).toMatchObject({
      body: [{ _uid: "a", component: "card", headline: "Hi" }],
    });
  });

  it("should count the run for the journal", () => {
    const outcome = applyMigration({
      migration,
      id: "0001-rename",
      space: "12345",
      stories,
    });

    expect(outcome.run).toMatchObject({
      space: "12345",
      migration: "0001-rename",
      stories: 1,
      blocks: 1,
    });
    expect(outcome.inverse).toEqual([
      expect.objectContaining({ story: 1, patches: expect.any(Array) }),
    ]);
  });

  it("should record the inverse that turns the migrated content back into the original", () => {
    const outcome = applyMigration({
      migration,
      id: "0001-rename",
      space: "12345",
      stories,
    });

    expect(outcome.inverse[0].patches).toEqual([
      expect.objectContaining({
        uid: "a",
        ops: expect.arrayContaining([
          expect.objectContaining({ kind: "set", key: "title", value: "Hi" }),
          expect.objectContaining({ kind: "unset", key: "headline" }),
        ]),
      }),
    ]);
  });

  it("should refuse a story that already contained repeated block ids and write nothing for it", () => {
    const outcome = applyMigration({
      migration,
      id: "0001-rename",
      space: "12345",
      stories: [
        {
          id: 3,
          slug: "broken",
          content: {
            _uid: "r3",
            component: "page",
            body: [
              { _uid: "dup", component: "card", title: "one" },
              { _uid: "dup", component: "card", title: "two" },
            ],
          },
        },
      ],
    });

    expect(outcome.writes).toHaveLength(0);
    expect(outcome.inverse).toHaveLength(0);
    expect(outcome.refusals).toEqual([
      { slug: "broken", reason: expect.stringContaining("already contains repeated block ids") },
    ]);
    expect(outcome.refusals[0].reason).toContain("dup");
    expect(outcome.refusals[0].reason).toContain(
      "stranding the record needed to roll back the run",
    );
  });

  it("should write a story whose split field is translated", () => {
    const splitName = defineMigration([
      splitField({ block: "author", field: "name", into: ["first_name", "last_name"] }, (value) =>
        String(value).split(" "),
      ),
    ]);

    const outcome = applyMigration({
      migration: splitName,
      id: "0001-split-name",
      space: "12345",
      stories: [
        {
          id: 1,
          slug: "home",
          content: {
            _uid: "r1",
            component: "page",
            body: [
              {
                _uid: "a",
                component: "author",
                name: "Ada Lovelace",
                name__i18n__de: "Ada Byron",
              },
            ],
          },
        },
      ],
    });

    expect(outcome.refusals).toEqual([]);
    expect(outcome.writes.map((write) => write.content)).toEqual([
      {
        _uid: "r1",
        component: "page",
        body: [
          {
            _uid: "a",
            component: "author",
            first_name: "Ada",
            last_name: "Lovelace",
            first_name__i18n__de: "Ada",
            last_name__i18n__de: "Byron",
          },
        ],
      },
    ]);
  });

  it("should refuse a story whose split would overwrite a value the target field holds", () => {
    const splitFullName = defineMigration([
      splitField(
        { block: "quote", field: "full_name", into: ["given_name", "family_name"] },
        (value) => String(value).split(" "),
      ),
    ]);

    const outcome = applyMigration({
      migration: splitFullName,
      id: "0003-split-full-name",
      space: "12345",
      stories: [
        {
          id: 1,
          slug: "home",
          content: {
            _uid: "r1",
            component: "page",
            body: [
              {
                _uid: "q",
                component: "quote",
                full_name: "John Smith",
                given_name: "Johnny",
                family_name: "S.",
              },
            ],
          },
        },
      ],
    });

    expect(outcome.writes).toEqual([]);
    expect(outcome.refusals).toEqual([
      {
        slug: "home",
        reason:
          'op 0 (splitField) on block q was refused: fields "given_name", "family_name" already hold values, and splitting "full_name" into them would overwrite them. Pass `overwrite: true` to overwrite them on purpose.',
      },
    ]);
  });

  it("should write no translation keys to a split target the space doesn't translate", () => {
    const splitPrice = defineMigration([
      splitField({ block: "offer", field: "price", into: ["amount", "currency"] }, (value) =>
        String(value).split(" "),
      ),
    ]);

    const outcome = applyMigration({
      migration: splitPrice,
      id: "0004-split-price",
      space: "12345",
      stories: [
        {
          id: 1,
          slug: "home",
          content: {
            _uid: "r1",
            component: "page",
            body: [
              { _uid: "o", component: "offer", price: "1000 EUR", price__i18n__de: "1000 Euro" },
            ],
          },
        },
      ],
      isTranslatable: (block, field) => !(block === "offer" && field === "amount"),
    });

    expect(outcome.refusals).toEqual([]);
    expect(outcome.writes.map((write) => write.content)).toEqual([
      {
        _uid: "r1",
        component: "page",
        body: [
          {
            _uid: "o",
            component: "offer",
            amount: "1000",
            currency: "EUR",
            currency__i18n__de: "Euro",
          },
        ],
      },
    ]);
  });

  it("should refuse a story whose migration keeps changing it on a rerun", () => {
    const appending = defineMigration([
      alterField({ block: "card", field: "title" }, (value) => `${String(value)}!`),
    ]);

    const outcome = applyMigration({
      migration: appending,
      id: "0002-append",
      space: "12345",
      stories,
    });

    expect(outcome.writes).toHaveLength(0);
    expect(outcome.refusals[0]).toMatchObject({ slug: "home" });
    expect(outcome.refusals[0].reason).toMatch(/second pass/);
  });

  it("should leave the story content it was handed untouched", () => {
    applyMigration({
      migration,
      id: "0001-rename",
      space: "12345",
      stories,
    });

    expect(stories[0].content).toMatchObject({
      body: [{ _uid: "a", component: "card", title: "Hi" }],
    });
  });
});

describe("applyMigration across ops and reruns", () => {
  function storyWith(body: unknown[]): StoryForMigration {
    return { id: 1, slug: "home", content: { _uid: "r", component: "page", body } };
  }

  function run(ops: MigrationOps<SchemaShape, SchemaShape>, story: StoryForMigration) {
    return applyMigration({
      migration: defineMigration<SchemaShape>(ops),
      id: "0001-x",
      space: "1",
      stories: [story],
    });
  }

  it("should address every op to the name the block had before the migration", () => {
    const outcome = run(
      [renameBlock({ block: "a", to: "b" }), renameField({ block: "a", field: "x", to: "y" })],
      storyWith([{ _uid: "k", component: "a", x: 1 }]),
    );

    expect(outcome.refusals).toEqual([]);
    expect(outcome.writes[0].content).toMatchObject({ body: [{ component: "b", y: 1 }] });
  });

  it("should refuse an op addressed to a name an earlier op introduced, which only a rerun would reach", () => {
    const outcome = run(
      [renameBlock({ block: "a", to: "b" }), renameField({ block: "b", field: "x", to: "y" })],
      storyWith([{ _uid: "k", component: "a", x: 1 }]),
    );

    expect(outcome.writes).toEqual([]);
    expect(outcome.refusals[0].reason).toMatch(/op 1 \(renameField\) on block k changed it again/);
  });

  it("should apply a later op to children an earlier `alterBlock` replaced", () => {
    const outcome = run(
      [
        alterBlock({ block: "page" }, (page: Record<string, unknown>) => ({
          ...page,
          body: (page.body as Record<string, unknown>[]).map((child) => ({ ...child })),
        })),
        renameField({ block: "card", field: "x", to: "y" }),
      ],
      storyWith([{ _uid: "k", component: "card", x: 1 }]),
    );

    expect(outcome.writes[0].content).toMatchObject({ body: [{ y: 1 }] });
  });

  it("should refuse a rename onto a field that already holds a value", () => {
    const outcome = run(
      [renameField({ block: "card", field: "headline", to: "subtitle" })],
      storyWith([{ _uid: "k", component: "card", headline: "A", subtitle: "B" }]),
    );

    expect(outcome.writes).toEqual([]);
    expect(outcome.refusals[0].reason).toMatch(/"subtitle" already holds a value/);
  });

  it("should rename onto a field that is present but empty", () => {
    const outcome = run(
      [renameField({ block: "card", field: "headline", to: "subtitle" })],
      storyWith([{ _uid: "k", component: "card", headline: "A", subtitle: "" }]),
    );

    expect(outcome.writes[0].content).toMatchObject({ body: [{ subtitle: "A" }] });
  });

  it("should let a rerun of a rename chain refuse rather than destroy data", () => {
    const chain: MigrationOps<SchemaShape, SchemaShape> = [
      renameField({ block: "card", field: "title", to: "headline" }),
      renameField({ block: "card", field: "subtitle", to: "title" }),
    ];
    const first = run(
      chain,
      storyWith([{ _uid: "k", component: "card", title: "Main", subtitle: "Sub" }]),
    );
    expect(first.writes[0].content).toMatchObject({ body: [{ headline: "Main", title: "Sub" }] });

    const second = run(chain, { ...first.writes[0].story, content: first.writes[0].content });

    expect(second.writes).toEqual([]);
    expect(second.refusals[0].reason).toMatch(/"headline" already holds a value/);
  });

  it("should refuse an `alterBlock` result that drops the block's `_uid` or `component`", () => {
    const outcome = run(
      [
        alterBlock(
          { block: "card" },
          (card: Record<string, unknown>) => ({ title: String(card.title).trim() }) as never,
        ),
      ],
      storyWith([{ _uid: "k", component: "card", title: " x " }]),
    );

    expect(outcome.writes).toEqual([]);
    expect(outcome.refusals[0].reason).toMatch(/op 0 \(alterBlock\) on block k was refused/);
  });

  it.each([
    ["null", null],
    ["a string", "card"],
    ["an array", [{ _uid: "k", component: "card" }]],
  ])("should refuse an `alterBlock` callback that returns %s", (_, returned) => {
    const outcome = run(
      [alterBlock({ block: "card" }, () => returned as never)],
      storyWith([{ _uid: "k", component: "card", title: "x" }]),
    );

    expect(outcome.writes).toEqual([]);
    expect(outcome.refusals[0].reason).toMatch(/op 0 \(alterBlock\) on block k was refused/);
  });

  it("should refuse a story whose shadowed duplicate uid is the one the migration targets", () => {
    const outcome = run(
      [renameField({ block: "card", field: "title", to: "headline" })],
      storyWith([
        { _uid: "dup", component: "card", title: "T" },
        { _uid: "dup", component: "text" },
      ]),
    );

    expect(outcome.writes).toEqual([]);
    expect(outcome.refusals[0].reason).toMatch(/already contains repeated block ids/);
  });

  it("should refuse a story whose callback throws and name the op and block", () => {
    const outcome = run(
      [alterField({ block: "card", field: "title" }, (value) => (value as string).toUpperCase())],
      storyWith([{ _uid: "k", component: "card", title: 42 }]),
    );

    expect(outcome.writes).toEqual([]);
    expect(outcome.refusals[0].reason).toMatch(
      /op 0 \(alterField\) on block k .*the callback threw/,
    );
  });

  describe("with a callback that returns a Promise", () => {
    const card = { _uid: "k", component: "card", title: "Ada Lovelace", subtitle: "Countess" };
    const asyncOps: [string, MigrationOps<SchemaShape, SchemaShape>[number]][] = [
      ["addField", addField({ block: "card", field: "slug" }, async () => "ada")],
      ["alterField", alterField({ block: "card", field: "title" }, async (value) => value)],
      ["alterBlock", alterBlock({ block: "card" }, (async (block: unknown) => block) as never)],
      [
        "splitField",
        splitField({ block: "card", field: "title", into: ["first", "last"] }, (async (
          value: unknown,
        ) => String(value).split(" ")) as never),
      ],
      [
        "mergeFields",
        mergeFields(
          { block: "card", fields: ["title", "subtitle"], into: "name" },
          async (values) => values.join(" "),
        ),
      ],
      ["expandBlock", expandBlock({ block: "card" }, (async (block: unknown) => [block]) as never)],
      ["reorderField", reorderField({ block: "page", field: "body" }, (async () => 1) as never)],
    ];

    it.each(asyncOps)("should refuse the story for %s", (_, op) => {
      const outcome = run([op], storyWith([card, { ...card, _uid: "l" }]));

      expect(outcome.writes).toEqual([]);
      expect(outcome.refusals[0].reason).toMatch(/callbacks must be synchronous/);
    });
  });
});

describe("applyMigration publish state", () => {
  const card = (uid: string) => ({
    _uid: `root-${uid}`,
    component: "page",
    body: [{ _uid: uid, component: "card", title: "Hi" }],
  });
  const draft: StoryForMigration = {
    id: 1,
    slug: "draft",
    content: card("a"),
    published: false,
    unpublished_changes: true,
  };
  const live: StoryForMigration = {
    id: 2,
    slug: "live",
    content: card("b"),
    published: true,
    unpublished_changes: false,
  };
  const liveWithChanges: StoryForMigration = {
    id: 3,
    slug: "live-with-changes",
    content: card("c"),
    published: true,
    unpublished_changes: true,
  };
  const all = [draft, live, liveWithChanges];

  const publishedSlugs = (publish?: "all" | "published" | "published-with-changes") =>
    applyMigration({ migration, id: "0001-rename", space: "12345", stories: all, publish })
      .writes.filter((write) => write.publish)
      .map((write) => write.story.slug);

  it("should publish nothing without a publish mode", () => {
    expect(publishedSlugs()).toEqual([]);
  });

  it("should publish every written story under `all`", () => {
    expect(publishedSlugs("all")).toEqual(["draft", "live", "live-with-changes"]);
  });

  it("should publish only stories whose live version matched the draft under `published`", () => {
    expect(publishedSlugs("published")).toEqual(["live"]);
  });

  it("should publish only stories with pending changes under `published-with-changes`", () => {
    expect(publishedSlugs("published-with-changes")).toEqual(["live-with-changes"]);
  });

  it("should count published stories written as drafts only, so their live shape is flagged", () => {
    const outcome = applyMigration({
      migration,
      id: "0001-rename",
      space: "12345",
      stories: all,
      publish: "published",
    });

    expect(outcome.publishedDraftOnly).toBe(1);
  });

  it("should record each story's publish state and whether the run published it", () => {
    const outcome = applyMigration({
      migration,
      id: "0001-rename",
      space: "12345",
      stories: all,
      publish: "published",
    });

    expect(
      outcome.inverse.map(({ story, before, publishedByRun }) => ({
        story,
        before,
        publishedByRun,
      })),
    ).toEqual([
      { story: 1, before: { published: false, unpublishedChanges: true }, publishedByRun: false },
      { story: 2, before: { published: true, unpublishedChanges: false }, publishedByRun: true },
      { story: 3, before: { published: true, unpublishedChanges: true }, publishedByRun: false },
    ]);
  });

  it("should treat a story without publish fields as an unpublished draft", () => {
    const outcome = applyMigration({
      migration,
      id: "0001-rename",
      space: "12345",
      stories: [{ id: 4, slug: "bare", content: card("d") }],
      publish: "published",
    });

    expect(outcome.writes[0].publish).toBe(false);
    expect(outcome.publishedDraftOnly).toBe(0);
  });
});

describe("settleRun", () => {
  const twoCards: StoryForMigration[] = [1, 2].map((id) => ({
    id,
    slug: `story-${id}`,
    content: {
      _uid: `r${id}`,
      component: "page",
      body: [{ _uid: `c${id}`, component: "card", title: "Hi" }],
    },
    published: true,
    unpublished_changes: false,
  }));
  const outcome = applyMigration({
    migration,
    id: "0001-rename",
    space: "12345",
    stories: twoCards,
    publish: "published",
  });

  it("should record only the writes that landed, counted again", () => {
    const settled = settleRun(outcome, [{ story: 2, published: true }]);

    expect(settled.inverse.map((entry) => entry.story)).toEqual([2]);
    expect(settled.run).toEqual({ ...outcome.run, stories: 1, blocks: 1 });
  });

  it("should record a write whose publish failed as a draft-only write", () => {
    const settled = settleRun(outcome, [
      { story: 1, published: false },
      { story: 2, published: true },
    ]);

    expect(settled.inverse.map(({ story, publishedByRun }) => ({ story, publishedByRun }))).toEqual(
      [
        { story: 1, publishedByRun: false },
        { story: 2, publishedByRun: true },
      ],
    );
  });
});

describe("applyMigration run record", () => {
  it("should give the run a journal id derived from the migration and the time it was applied", () => {
    const appliedAt = new Date("2026-10-07T12:00:00.000Z");
    const outcome = applyMigration({
      migration,
      id: "0001-rename",
      space: "12345",
      stories,
      appliedAt,
    });

    expect(outcome.run.id).toBe("2026-10-07T12-00-00-000Z-0001-rename");
    expect(outcome.run.appliedAt).toBe("2026-10-07T12:00:00.000Z");
  });
});

describe("applyMigration on release versions", () => {
  const content = {
    _uid: "r1",
    component: "page",
    body: [{ _uid: "a", component: "card", title: "Hi" }],
  };
  const main: StoryForMigration = {
    id: 1,
    slug: "home",
    content,
    published: true,
    unpublished_changes: false,
  };
  const inRelease: StoryForMigration = { ...main, release: 7 };

  it("should record the release a version belongs to, apart from the story's main version", () => {
    const outcome = applyMigration({
      migration,
      id: "0001-rename",
      space: "12345",
      stories: [main, inRelease],
    });

    expect(outcome.inverse.map(({ story, release }) => ({ story, release }))).toEqual([
      { story: 1, release: undefined },
      { story: 1, release: 7 },
    ]);
    expect(outcome.run).toMatchObject({ stories: 2, blocks: 2 });
  });

  it("should record the releases the run covered, even those it changed nothing in", () => {
    const outcome = applyMigration({
      migration,
      id: "0001-rename",
      space: "12345",
      stories: [main],
      releases: [
        { id: 7, stories: [1] },
        { id: 8, stories: [] },
      ],
    });

    expect(outcome.run.releases).toEqual([
      { id: 7, stories: [1] },
      { id: 8, stories: [] },
    ]);
  });

  it("should name the release of a version it refused", () => {
    const repeated = {
      _uid: "r1",
      component: "page",
      body: [
        { _uid: "a", component: "card", title: "one" },
        { _uid: "a", component: "card", title: "two" },
      ],
    };

    const outcome = applyMigration({
      migration,
      id: "0001-rename",
      space: "12345",
      stories: [{ ...inRelease, content: repeated }],
    });

    expect(outcome.refusals).toEqual([
      { slug: "home", release: 7, reason: expect.stringContaining("repeated block ids") },
    ]);
  });

  it("should never publish a release version, since deploying the release publishes it", () => {
    const outcome = applyMigration({
      migration,
      id: "0001-rename",
      space: "12345",
      stories: [main, inRelease],
      publish: "all",
    });

    expect(outcome.writes.map((write) => write.publish)).toEqual([true, false]);
    expect(outcome.inverse.map((entry) => entry.publishedByRun)).toEqual([true, false]);
  });

  it("should not count a release version as a published story written as a draft only", () => {
    const outcome = applyMigration({
      migration,
      id: "0001-rename",
      space: "12345",
      stories: [main, inRelease],
    });

    expect(outcome.publishedDraftOnly).toBe(1);
  });

  it("should settle the main and the release version of a story apart", () => {
    const outcome = applyMigration({
      migration,
      id: "0001-rename",
      space: "12345",
      stories: [main, inRelease],
    });

    const settled = settleRun(outcome, [{ story: 1, release: 7, published: false }]);

    expect(settled.inverse.map(({ story, release }) => ({ story, release }))).toEqual([
      { story: 1, release: 7 },
    ]);
    expect(settled.run).toMatchObject({ stories: 1, blocks: 1 });
  });
});
