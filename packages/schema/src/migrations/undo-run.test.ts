import { describe, expect, it, vi } from "vitest";
import { applyMigration, type StoryForMigration } from "./apply-migration";
import { defineMigration, type MigrationOps } from "./define-migration";
import type { Journal, MigrationRun, StoryInverse } from "./journal";
import {
  alterField,
  expandBlock,
  removeField,
  renameField,
  unwrapChildren,
  wrapChildren,
} from "./ops";
import type { SchemaShape } from "./types";
import type { BlockPatch } from "./patch";
import { planUndo, undoStories } from "./undo-run";

function journalHolding(runs: MigrationRun[], inverse: Record<string, StoryInverse[]>): Journal {
  return {
    record: vi.fn(),
    remove: vi.fn(),
    list: async () => runs,
    read: async (id) => runs.find((entry) => entry.id === id),
    readInverse: async (id) => inverse[id] ?? [],
  };
}

const run: MigrationRun = {
  id: "run-1",
  space: "12345",
  migration: "0001-rename",
  appliedAt: "2026-09-23T10:00:00.000Z",
  stories: 1,
  blocks: 1,
};

function entry(story: number, patches: BlockPatch[], publishedByRun = false): StoryInverse {
  return {
    story,
    patches,
    before: { published: publishedByRun, unpublishedChanges: false },
    publishedByRun,
  };
}

function home(body: unknown[], overrides: Partial<StoryForMigration> = {}): StoryForMigration {
  return { id: 1, slug: "home", content: { _uid: "r", component: "page", body }, ...overrides };
}

const renameBack: BlockPatch = {
  uid: "a",
  component: "card",
  ops: [
    { kind: "set", key: "title", value: "Hi" },
    { kind: "unset", key: "headline", expect: "Hi" },
  ],
};

const restoreTitle = (uid: string): BlockPatch => ({
  uid,
  component: "card",
  ops: [{ kind: "set", key: "title", value: "Hi", expect: "Hi" }],
});

describe("planUndo", () => {
  it("should name every story the run recorded", async () => {
    const journal = journalHolding([run], {
      "run-1": [entry(1, [renameBack]), entry(2, [renameBack])],
    });

    const plan = await planUndo({ journal, space: "12345", id: "run-1" });

    expect(plan.run).toEqual(run);
    expect(plan.stories).toEqual([1, 2]);
  });

  it("should throw for a run id the journal does not hold", async () => {
    const journal = journalHolding([run], {});

    await expect(planUndo({ journal, space: "12345", id: "no-such-run" })).rejects.toThrow(
      /no-such-run/,
    );
  });

  it("should throw for a run recorded against a different space", async () => {
    const journal = journalHolding([run], { "run-1": [] });

    await expect(planUndo({ journal, space: "99999", id: "run-1" })).rejects.toThrow(
      /recorded for space 12345, not space 99999/,
    );
  });

  describe("with later runs", () => {
    const later = (id: string, overrides: Partial<MigrationRun> = {}): MigrationRun => ({
      ...run,
      id,
      migration: `0002-${id}`,
      ...overrides,
    });

    it("should refuse while a later run that changed the same block is applied, naming the newest first", async () => {
      const journal = journalHolding([run, later("run-2"), later("run-3")], {
        "run-1": [entry(1, [renameBack])],
        "run-2": [entry(1, [restoreTitle("a")])],
        "run-3": [entry(1, [restoreTitle("a")])],
      });

      await expect(planUndo({ journal, space: "12345", id: "run-1" })).rejects.toThrow(
        "Roll them back first, newest first:\n  - run-3\n  - run-2",
      );
    });

    it("should refuse when a later run moved the block inside another one", async () => {
      const wrapped: BlockPatch = {
        uid: "r",
        component: "page",
        ops: [
          {
            kind: "listRemove",
            key: "body",
            uid: "w",
            expect: { _uid: "w", component: "wrapper", items: [{ _uid: "a", component: "card" }] },
          },
        ],
      };
      const journal = journalHolding([run, later("run-2")], {
        "run-1": [entry(1, [renameBack])],
        "run-2": [entry(1, [wrapped])],
      });

      await expect(planUndo({ journal, space: "12345", id: "run-1" })).rejects.toThrow(/run-2/);
    });

    it("should allow it when later runs changed other blocks, other stories, or were undone", async () => {
      const journal = journalHolding(
        [run, later("run-2"), later("run-3"), later("run-4", { undoneAt: "2026-09-24" })],
        {
          "run-1": [entry(1, [renameBack])],
          "run-2": [entry(1, [restoreTitle("b")])],
          "run-3": [entry(2, [restoreTitle("a")])],
          "run-4": [entry(1, [restoreTitle("a")])],
        },
      );

      const plan = await planUndo({ journal, space: "12345", id: "run-1" });

      expect(plan.stories).toEqual([1]);
    });
  });
});

describe("undoStories", () => {
  it("should replay the recorded inverse against current content", () => {
    const outcome = undoStories({
      inverse: [entry(1, [renameBack])],
      stories: [home([{ _uid: "a", component: "card", headline: "Hi" }])],
    });

    expect(outcome.conflicts).toEqual([]);
    expect(outcome.writes).toEqual([
      expect.objectContaining({
        content: expect.objectContaining({ body: [{ _uid: "a", component: "card", title: "Hi" }] }),
      }),
    ]);
  });

  it("should keep an edit to a field the run did not change without reporting a conflict", () => {
    const outcome = undoStories({
      inverse: [entry(1, [renameBack])],
      stories: [home([{ _uid: "a", component: "card", headline: "Hi", subtitle: "Edited" }])],
    });

    expect(outcome.conflicts).toEqual([]);
    expect(outcome.writes[0]?.content).toMatchObject({
      body: [{ _uid: "a", component: "card", title: "Hi", subtitle: "Edited" }],
    });
  });

  it("should leave the story it was handed untouched, so a failed write cannot half-apply", () => {
    const story = home([{ _uid: "a", component: "card", headline: "Hi" }]);

    undoStories({ inverse: [entry(1, [renameBack])], stories: [story] });

    expect(story.content).toEqual({
      _uid: "r",
      component: "page",
      body: [{ _uid: "a", component: "card", headline: "Hi" }],
    });
  });

  it("should report a conflicting block once with every field edited since the run", () => {
    const outcome = undoStories({
      inverse: [
        entry(1, [
          {
            uid: "a",
            component: "card",
            ops: [
              { kind: "set", key: "title", value: "Hi", expect: "Hi" },
              { kind: "unset", key: "headline", expect: "Hi" },
            ],
          },
        ]),
      ],
      stories: [home([{ _uid: "a", component: "card", title: "edited since" }])],
    });

    expect(outcome.conflicts).toEqual([
      { slug: "home", blocks: [{ uid: "a", component: "card", fields: ["title", "headline"] }] },
    ]);
    expect(outcome.writes).toEqual([]);
  });

  it("should overwrite a conflicting block under force and still report it", () => {
    const outcome = undoStories({
      inverse: [entry(1, [restoreTitle("a")])],
      stories: [home([{ _uid: "a", component: "card", title: "edited since" }])],
      force: true,
    });

    expect(outcome.conflicts).toEqual([
      { slug: "home", blocks: [{ uid: "a", component: "card", fields: ["title"] }] },
    ]);
    expect(outcome.unrestorable).toEqual([]);
    expect(outcome.writes[0]?.content).toMatchObject({
      body: [{ _uid: "a", component: "card", title: "Hi" }],
    });
  });

  it("should report blocks the story no longer holds and offer no write for them", () => {
    const outcome = undoStories({
      inverse: [
        entry(1, [
          { uid: "gone", component: "card", ops: [{ kind: "set", key: "title", value: "Hi" }] },
        ]),
      ],
      stories: [home([])],
    });

    expect(outcome.missing).toEqual([{ slug: "home", count: 1 }]);
    expect(outcome.conflicts).toEqual([]);
    expect(outcome.writes).toEqual([]);
  });

  it("should still write the blocks it could undo in a story that also has a conflict", () => {
    const outcome = undoStories({
      inverse: [
        entry(1, [
          { uid: "a", component: "card", ops: [{ kind: "set", key: "title", value: "Hi" }] },
          restoreTitle("b"),
        ]),
      ],
      stories: [
        home([
          { _uid: "a", component: "card" },
          { _uid: "b", component: "card", title: "edited since" },
        ]),
      ],
    });

    expect(outcome.conflicts).toEqual([
      { slug: "home", blocks: [{ uid: "b", component: "card", fields: ["title"] }] },
    ]);
    expect(outcome.writes[0]?.content).toMatchObject({
      body: [
        { _uid: "a", component: "card", title: "Hi" },
        { _uid: "b", component: "card", title: "edited since" },
      ],
    });
  });

  it("should report recorded stories it was not handed instead of skipping them silently", () => {
    const outcome = undoStories({
      inverse: [entry(1, [renameBack]), entry(2, [renameBack])],
      stories: [home([{ _uid: "a", component: "card", headline: "Hi" }])],
    });

    expect(outcome.writes.map((write) => write.story.id)).toEqual([1]);
    expect(outcome.unread).toEqual([2]);
  });

  it("should republish a story the run published", () => {
    const outcome = undoStories({
      inverse: [entry(1, [renameBack], true)],
      stories: [
        home([{ _uid: "a", component: "card", headline: "Hi" }], {
          published: true,
          unpublished_changes: false,
        }),
      ],
    });

    expect(outcome.writes[0]?.publish).toBe(true);
    expect(outcome.notRepublished).toEqual([]);
  });

  it("should not publish a story the run left as a draft", () => {
    const outcome = undoStories({
      inverse: [entry(1, [renameBack], false)],
      stories: [
        home([{ _uid: "a", component: "card", headline: "Hi" }], {
          published: true,
          unpublished_changes: false,
        }),
      ],
    });

    expect(outcome.writes[0]?.publish).toBe(false);
  });

  it("should leave a story the run published as a draft once an editor changed its draft", () => {
    const outcome = undoStories({
      inverse: [entry(1, [renameBack], true)],
      stories: [
        home([{ _uid: "a", component: "card", headline: "Hi" }], {
          published: true,
          unpublished_changes: true,
        }),
      ],
    });

    expect(outcome.writes[0]?.publish).toBe(false);
    expect(outcome.notRepublished).toEqual(["home"]);
  });
});

describe("undoStories publish state", () => {
  it("should report a story the run published for the first time instead of republishing it", () => {
    const outcome = undoStories({
      inverse: [
        {
          story: 1,
          patches: [renameBack],
          before: { published: false, unpublishedChanges: false },
          publishedByRun: true,
        },
      ],
      stories: [
        home([{ _uid: "a", component: "card", headline: "Hi" }], {
          published: true,
          unpublished_changes: false,
        }),
      ],
    });

    expect(outcome.writes[0]?.publish).toBe(false);
    expect(outcome.firstPublishedByRun).toEqual(["home"]);
  });

  it("should not report a first publish for a story the run did not get to publish", () => {
    const outcome = undoStories({
      inverse: [
        {
          story: 1,
          patches: [renameBack],
          before: { published: false, unpublishedChanges: false },
          publishedByRun: true,
        },
      ],
      stories: [
        home([{ _uid: "a", component: "card", headline: "Hi" }], {
          published: false,
          unpublished_changes: false,
        }),
      ],
    });

    expect(outcome.writes[0]?.publish).toBe(false);
    expect(outcome.firstPublishedByRun).toEqual([]);
  });

  it("should not republish a story unpublished since the run", () => {
    const outcome = undoStories({
      inverse: [entry(1, [renameBack], true)],
      stories: [
        home([{ _uid: "a", component: "card", headline: "Hi" }], {
          published: false,
          unpublished_changes: false,
        }),
      ],
    });

    expect(outcome.writes[0]?.publish).toBe(false);
    expect(outcome.notRepublished).toEqual(["home"]);
  });

  it("should not republish a story whose publish state was not passed in", () => {
    const outcome = undoStories({
      inverse: [entry(1, [renameBack], true)],
      stories: [home([{ _uid: "a", component: "card", headline: "Hi" }])],
    });

    expect(outcome.writes[0]?.publish).toBe(false);
    expect(outcome.notRepublished).toEqual(["home"]);
  });
});

describe("undoStories after an undo whose republish failed", () => {
  const restoredBody = [{ _uid: "a", component: "card", title: "Hi" }];
  const pending: StoryInverse = {
    ...entry(1, [renameBack], true),
    pendingRepublish: { draft: home(restoredBody).content },
  };

  it("should publish the restored draft while the story still holds it", () => {
    const outcome = undoStories({
      inverse: [pending],
      stories: [home(restoredBody, { published: true, unpublished_changes: true })],
    });

    expect(outcome.writes).toEqual([
      {
        story: expect.objectContaining({ id: 1 }),
        content: home(restoredBody).content,
        publish: true,
        publishOnly: true,
      },
    ]);
    expect(outcome.notRepublished).toEqual([]);
  });

  it("should not publish a restored draft an editor changed since", () => {
    const outcome = undoStories({
      inverse: [pending],
      stories: [
        home([...restoredBody, { _uid: "b", component: "card", title: "New" }], {
          published: true,
          unpublished_changes: true,
        }),
      ],
    });

    expect(outcome.writes).toEqual([]);
    expect(outcome.notRepublished).toEqual(["home"]);
  });

  it("should not publish a restored draft of a story unpublished since", () => {
    const outcome = undoStories({
      inverse: [pending],
      stories: [home(restoredBody, { published: false, unpublished_changes: false })],
    });

    expect(outcome.writes).toEqual([]);
    expect(outcome.notRepublished).toEqual(["home"]);
  });

  it("should leave a story alone whose live version matches its draft again", () => {
    const outcome = undoStories({
      inverse: [pending],
      stories: [home(restoredBody, { published: true, unpublished_changes: false })],
    });

    expect(outcome.writes).toEqual([]);
    expect(outcome.notRepublished).toEqual([]);
  });
});

describe("undoStories after a recorded run", () => {
  type Content = { _uid: string; component: string; [key: string]: unknown };

  function migrate(ops: MigrationOps<SchemaShape, SchemaShape>, content: Content) {
    const outcome = applyMigration({
      migration: defineMigration<SchemaShape>(ops),
      id: "0001-x",
      space: "1",
      stories: [{ id: 1, slug: "home", content }],
    });
    expect(outcome.refusals).toEqual([]);
    return { inverse: outcome.inverse, content: outcome.writes[0].content as Content };
  }

  function undo(inverse: StoryInverse[], content: unknown, force = false) {
    return undoStories({ inverse, stories: [{ id: 1, slug: "home", content }], force });
  }

  const uids = (list: unknown) => (list as { _uid: string }[]).map((item) => item._uid);

  const firstBlockOf = (outcome: ReturnType<typeof undo>) =>
    ((outcome.writes[0]?.content as Content).body as Content[])[0];

  it("should put a renamed field back where it was in the block", () => {
    const original: Content = {
      _uid: "r",
      component: "page",
      body: [
        { _uid: "a", component: "card", title: "Hi", title__i18n__de: "Hallo", subtitle: "Sub" },
      ],
    };
    const run = migrate(
      [renameField({ block: "card", field: "title", to: "headline" })],
      structuredClone(original),
    );

    const outcome = undo(run.inverse, run.content);

    expect(Object.keys(firstBlockOf(outcome)!)).toEqual([
      "_uid",
      "component",
      "title",
      "title__i18n__de",
      "subtitle",
    ]);
  });

  it("should put a removed field back where it was in the block", () => {
    const original: Content = {
      _uid: "r",
      component: "page",
      body: [{ _uid: "a", component: "card", title: "Hi", subtitle: "Sub" }],
    };
    const run = migrate(
      [removeField({ block: "card", field: "title" })],
      structuredClone(original),
    );

    const outcome = undo(run.inverse, run.content);

    expect(outcome.writes[0]?.content).toEqual(original);
    expect(Object.keys(firstBlockOf(outcome)!)).toEqual(["_uid", "component", "title", "subtitle"]);
  });

  it("should still restore a field whose preceding field was removed since the run", () => {
    const run = migrate([renameField({ block: "card", field: "title", to: "headline" })], {
      _uid: "r",
      component: "page",
      body: [{ _uid: "a", component: "card", eyebrow: "New", title: "Hi", subtitle: "Sub" }],
    });
    const [migrated] = run.content.body as Content[];
    delete migrated!.eyebrow;

    const outcome = undo(run.inverse, run.content);

    expect(outcome.conflicts).toEqual([]);
    expect(firstBlockOf(outcome)).toEqual({
      _uid: "a",
      component: "card",
      title: "Hi",
      subtitle: "Sub",
    });
  });

  it("should put expanded blocks back in their original order", () => {
    const original: Content = {
      _uid: "r",
      component: "page",
      body: [
        { _uid: "a", component: "pair" },
        { _uid: "d", component: "text" },
        { _uid: "e", component: "pair" },
      ],
    };
    const run = migrate(
      [
        expandBlock({ block: "pair" }, (pair: Record<string, unknown>) => [
          { _uid: `${String(pair._uid)}1`, component: "text" },
          { _uid: `${String(pair._uid)}2`, component: "text" },
        ]),
      ],
      structuredClone(original),
    );
    expect(uids(run.content.body)).toEqual(["a1", "a2", "d", "e1", "e2"]);

    const outcome = undo(run.inverse, run.content);

    expect(outcome.conflicts).toEqual([]);
    expect(outcome.writes[0].content).toEqual(original);
  });

  it("should put unwrapped containers back in their original order", () => {
    const original: Content = {
      _uid: "r",
      component: "page",
      body: [
        { _uid: "w1", component: "grid", items: [{ _uid: "x", component: "card" }] },
        { _uid: "d", component: "text" },
        { _uid: "w2", component: "grid", items: [{ _uid: "y", component: "card" }] },
      ],
    };
    const run = migrate(
      [unwrapChildren({ block: "page", field: "body", from: { block: "grid", field: "items" } })],
      structuredClone(original),
    );

    const outcome = undo(run.inverse, run.content);

    expect(outcome.writes[0].content).toEqual(original);
  });

  describe("an edit made after a structural op", () => {
    const original: Content = {
      _uid: "r",
      component: "page",
      body: [{ _uid: "c", component: "card", title: "A" }],
      aside: [],
    };
    const wrap = [
      wrapChildren({ block: "page", field: "body", into: { block: "grid", field: "items" } }),
    ];

    function wrapped() {
      const run = migrate(wrap, structuredClone(original));
      const grid = (run.content.body as Content[])[0];
      return { ...run, grid, child: (grid.items as Content[])[0] };
    }

    it("should report an edited child as a conflict and keep the edit", () => {
      const run = wrapped();
      run.child.title = "Edited";

      const outcome = undo(run.inverse, run.content);

      expect(outcome.conflicts).toEqual([
        { slug: "home", blocks: [{ uid: "r", component: "page", fields: ["body"] }] },
      ]);
      expect(outcome.writes).toEqual([]);
    });

    it("should report a block added inside the wrapper as a conflict", () => {
      const run = wrapped();
      (run.grid.items as Content[]).push({ _uid: "new", component: "card" });

      expect(undo(run.inverse, run.content).conflicts).toEqual([
        { slug: "home", blocks: [{ uid: "r", component: "page", fields: ["body"] }] },
      ]);
    });

    it("should never repeat a uid, even under force, when a child moved elsewhere", () => {
      const run = wrapped();
      run.grid.items = [];
      run.content.aside = [run.child];

      const outcome = undo(run.inverse, run.content, true);

      expect(outcome.conflicts).toEqual([
        { slug: "home", blocks: [{ uid: "r", component: "page", fields: ["body"] }] },
      ]);
      expect(outcome.unrestorable).toEqual([
        { slug: "home", blocks: [{ uid: "r", component: "page", fields: ["body"] }] },
      ]);
      expect(outcome.writes).toEqual([]);
    });
  });

  it("should report an edit to a block inside a renamed field", () => {
    const run = migrate([renameField({ block: "page", field: "body", to: "content" })], {
      _uid: "r",
      component: "page",
      body: [{ _uid: "c", component: "card", title: "Old" }],
    });
    (run.content.content as Content[])[0].title = "Edited";

    const outcome = undo(run.inverse, run.content);

    expect(outcome.conflicts).toEqual([
      { slug: "home", blocks: [{ uid: "r", component: "page", fields: ["content"] }] },
    ]);
    expect(outcome.writes).toEqual([]);
  });

  it("should restore a value an op turned into a block list", () => {
    const original: Content = { _uid: "r", component: "page", media: "https://x" };
    const run = migrate(
      [
        alterField({ block: "page", field: "media" }, (value) =>
          typeof value === "string" ? [{ _uid: "img", component: "image", src: value }] : value,
        ),
      ],
      structuredClone(original),
    );

    expect(undo(run.inverse, run.content).writes[0].content).toEqual(original);
  });

  it("should treat a second undo of the same run as already done", () => {
    const run = migrate([renameField({ block: "card", field: "title", to: "headline" })], {
      _uid: "r",
      component: "page",
      body: [{ _uid: "c", component: "card", title: "T" }],
    });
    const first = undo(run.inverse, run.content);

    const second = undo(run.inverse, first.writes[0].content);

    expect(second.conflicts).toEqual([]);
    expect(second.writes).toEqual([]);
  });
});

describe("undo of release versions", () => {
  const inRelease = (story: number, release: number, patches: BlockPatch[]): StoryInverse => ({
    ...entry(story, patches),
    release,
  });

  it("should plan the main stories and the release versions apart", async () => {
    const journal = journalHolding([run], {
      "run-1": [entry(1, [renameBack]), inRelease(1, 7, [renameBack]), inRelease(2, 8, [])],
    });

    const plan = await planUndo({ journal, space: "12345", id: "run-1" });

    expect(plan.stories).toEqual([1]);
    expect(plan.releaseStories).toEqual([
      { story: 1, release: 7 },
      { story: 2, release: 8 },
    ]);
  });

  it("should refuse while a later run changed the main content's block the run changed in a release, which a deploy makes main content", async () => {
    const journal = journalHolding([run, { ...run, id: "run-2", migration: "0002-later" }], {
      "run-1": [inRelease(1, 7, [renameBack])],
      "run-2": [entry(1, [restoreTitle("a")])],
    });

    await expect(planUndo({ journal, space: "12345", id: "run-1" })).rejects.toThrow(/run-2/);
  });

  it("should refuse while a later run changed the same block in the same release", async () => {
    const journal = journalHolding([run, { ...run, id: "run-2", migration: "0002-later" }], {
      "run-1": [inRelease(1, 7, [renameBack])],
      "run-2": [inRelease(1, 7, [restoreTitle("a")])],
    });

    await expect(planUndo({ journal, space: "12345", id: "run-1" })).rejects.toThrow(/run-2/);
  });

  it("should restore each version of a story from its own inverse", () => {
    const outcome = undoStories({
      inverse: [entry(1, [renameBack]), inRelease(1, 7, [{ ...renameBack, uid: "b" }])],
      stories: [
        home([{ _uid: "a", component: "card", headline: "Hi" }]),
        home([{ _uid: "b", component: "card", headline: "Hi" }], { release: 7 }),
      ],
    });

    expect(
      outcome.writes.map((write) => ({ release: write.story.release, content: write.content })),
    ).toEqual([
      {
        release: undefined,
        content: {
          _uid: "r",
          component: "page",
          body: [{ _uid: "a", component: "card", title: "Hi" }],
        },
      },
      {
        release: 7,
        content: {
          _uid: "r",
          component: "page",
          body: [{ _uid: "b", component: "card", title: "Hi" }],
        },
      },
    ]);
  });

  it("should never publish a release version", () => {
    const outcome = undoStories({
      inverse: [{ ...inRelease(1, 7, [renameBack]), publishedByRun: true }],
      stories: [
        home([{ _uid: "a", component: "card", headline: "Hi" }], {
          release: 7,
          published: true,
          unpublished_changes: false,
        }),
      ],
    });

    expect(outcome.writes[0]?.publish).toBe(false);
  });

  it("should report a release version it was not handed as unread", () => {
    const outcome = undoStories({
      inverse: [inRelease(1, 7, [renameBack])],
      stories: [home([{ _uid: "a", component: "card", headline: "Hi" }])],
    });

    expect(outcome.writes).toEqual([]);
    expect(outcome.unread).toEqual([1]);
  });
});

describe("undoStories of a release version marked for a republish", () => {
  it("should never publish it, since only the main version is published", () => {
    const outcome = undoStories({
      inverse: [
        {
          ...entry(1, [renameBack], true),
          release: 7,
          pendingRepublish: { draft: { _uid: "r", component: "page", body: [] } },
        },
      ],
      stories: [home([], { release: 7, published: true, unpublished_changes: true })],
    });

    expect(outcome.writes).toEqual([]);
  });
});
