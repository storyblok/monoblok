import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { vol } from "memfs";
import {
  addField,
  alterField,
  coerceField,
  defineBlock,
  defineField,
  defineMigration,
  fieldsToBlock,
  mergeFields,
  removeField,
  renameBlock,
  renameField,
  splitField,
  wrapChildren,
} from "@storyblok/schema";
import "../index";
import { migrationsCommand } from "../command";
import { DEFAULT_SPACE } from "../../__tests__/helpers";
import { getUI } from "../../../lib/ui";
import * as storyActions from "../../stories/actions";
import { APIError } from "../../../utils/error/api-error";
import { session } from "../../../session";
import { loggedInSessionState, loggedOutSessionState } from "../../../../test/setup";
import {
  createRemoteSpace,
  journalEntries,
  MIGRATIONS_DIRECTORY,
  storyWithCard,
} from "../__tests__/content-migrations";

vi.mock("../../../utils/user-module", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/user-module")>()),
  importUserModuleDefault: vi.fn(),
}));

let schemaModule: Record<string, unknown> = {};
/** Schema snapshot exports by migration id, or the error loading the snapshot throws. */
let snapshotModules: Record<string, Record<string, unknown> | Error> = {};
vi.mock("../../../utils/schema/classify-exports", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/schema/classify-exports")>()),
  loadSchemaModule: async (path: string) => {
    const snapshot = Object.entries(snapshotModules).find(([id]) =>
      path.endsWith(`${id}.before.ts`),
    )?.[1];
    if (snapshot instanceof Error) throw snapshot;
    return snapshot ?? schemaModule;
  },
}));

const server = setupServer();

const apply = (...args: string[]): Promise<unknown> =>
  migrationsCommand.parseAsync(["node", "test", "run", ...args, "--space", DEFAULT_SPACE]);

/** The ids `migrations list --pending` prints. */
async function pending(): Promise<string> {
  const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  await migrationsCommand.parseAsync([
    "node",
    "test",
    "list",
    "--pending",
    "--space",
    DEFAULT_SPACE,
  ]);
  const printed = write.mock.calls.map(([chunk]) => String(chunk)).join("");
  write.mockRestore();
  return printed;
}

const renameCardTitle = defineMigration([
  renameField({ block: "card", field: "title", to: "headline" }),
]);
const renameCardToTeaser = defineMigration([renameBlock({ block: "card", to: "teaser" })]);
const wrapPageBody = defineMigration([
  wrapChildren({ block: "page", field: "body", into: { block: "grid", field: "items" } }),
]);
const cardBlock = defineBlock({ name: "card", fields: [defineField("title", { type: "text" })] });
const pageBlock = defineBlock({ name: "page", fields: [defineField("body", { type: "bloks" })] });

/** Writes a `.before.ts` snapshot beside a migration, exporting `blocks`. */
function hasSnapshot(id: string, ...blocks: unknown[]): void {
  vol.fromJSON({ [`${MIGRATIONS_DIRECTORY}/${id}.before.ts`]: "export {};" });
  snapshotModules[id] = {
    ...Object.fromEntries(blocks.map((block, index) => [`block${index}`, block])),
    snapshotFormat: 1,
  };
}

function hasNameOnlyBlocks(id: string, ...names: string[]): void {
  const snapshot = snapshotModules[id];
  if (snapshot instanceof Error || !snapshot) throw new Error(`no snapshot for ${id}`);
  snapshot.nameOnlyBlocks = names;
}

const renameTeaserTitle = defineMigration([
  renameField({ block: "teaser", field: "title", to: "headline" }),
]);

const storyWithRepeatedIds = (id = 1) =>
  storyWithCard({
    id,
    slug: `repeated-${id}`,
    full_slug: `repeated-${id}`,
    content: {
      _uid: `root-${id}`,
      component: "page",
      body: [
        { _uid: "dup", component: "card", title: "one" },
        { _uid: "dup", component: "card", title: "two" },
      ],
    },
  });

describe("migrations run command for content migrations", () => {
  let space: ReturnType<typeof createRemoteSpace>;

  beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
  afterEach(() => {
    server.resetHandlers();
    vi.restoreAllMocks();
  });
  afterAll(() => server.close());

  beforeEach(() => {
    schemaModule = {};
    snapshotModules = {};
    space = createRemoteSpace(server);
    space.hasReleases();
  });

  it("should write the migrated content of every story the migration changed", async () => {
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithCard());
    space.canUpdateStories();

    await apply();

    expect(space.writes).toEqual([
      {
        id: 1,
        content: expect.objectContaining({
          body: [{ _uid: "card-1", component: "card", headline: "Hi" }],
        }),
        publish: false,
      },
    ]);
  });

  it("should skip ops on a field a later migration renamed when every migration reruns", async () => {
    space.hasMigrations(
      [
        "0001-add-noindex",
        defineMigration([addField({ block: "page", field: "noindex" }, () => false)]),
      ],
      [
        "0002-rename-noindex",
        defineMigration([renameField({ block: "page", field: "noindex", to: "hide" })]),
      ],
    );
    space.hasBlocks({ page: ["body", "hide"] });
    space.hasStories(
      storyWithCard({ content: { _uid: "root", component: "page", body: [], hide: false } }),
    );
    space.canUpdateStories();
    const warn = vi.spyOn(getUI(), "warn");
    const info = vi.spyOn(getUI(), "info");
    process.exitCode = undefined;

    await apply();

    expect(space.writes).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      '0001-add-noindex: addField page.noindex skipped: the page block in the space has no field "noindex". Either a later schema push removed it, or the schema change the migration was written for isn\'t pushed yet.',
    );
    expect(info).toHaveBeenCalledWith(
      "0001-add-noindex: every op was skipped because the space's blocks don't match it, so nothing was applied. If a later schema push changed these fields, the migration is superseded and there's nothing left to do. If the schema change it was written for isn't pushed yet, run \"storyblok schema push\" first, then run the migration again.",
    );
    expect(process.exitCode).toBeUndefined();
  });

  it("should keep a migration pending when it skipped some of its ops", async () => {
    space.hasMigrations([
      "0001-card-headline",
      defineMigration([
        renameField({ block: "card", field: "title", to: "headline" }),
        alterField({ block: "card", field: "title" }, (title) => String(title).toUpperCase()),
      ]),
    ]);
    space.hasBlocks({ card: ["title"], page: { body: "bloks" } });
    space.hasStories(storyWithCard());
    space.canUpdateStories();

    await apply();

    expect(space.writes).toEqual([
      expect.objectContaining({
        content: expect.objectContaining({
          body: [{ _uid: "card-1", component: "card", title: "HI" }],
        }),
      }),
    ]);
    expect(journalEntries()).toEqual([expect.objectContaining({ partial: true })]);
    expect(await pending()).toBe("0001-card-headline\n");
  });

  it("should skip moving fields into a block while the space holds the fields again", async () => {
    space.hasMigrations([
      "0001-card-meta",
      defineMigration([
        fieldsToBlock({
          block: "card",
          fields: { title: "og_title" },
          into: { block: "meta", field: "meta" },
        }),
      ]),
    ]);
    space.hasBlocks({ card: ["title", "meta"], page: ["body"] });
    space.hasStories(storyWithCard());
    space.canUpdateStories();
    const warn = vi.spyOn(getUI(), "warn");

    await apply();

    expect(space.writes).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'fieldsToBlock card skipped: the card block in the space has the field "title" again.',
      ),
    );
  });

  it("should apply an op whose field a later op of the same migration consumes", async () => {
    space.hasMigrations([
      "0001-card-hero",
      defineMigration([
        renameField({ block: "card", field: "title", to: "heading" }),
        fieldsToBlock({
          block: "card",
          fields: { heading: "headline" },
          into: { block: "hero", field: "hero" },
        }),
      ]),
    ]);
    space.hasBlocks({ card: { hero: "bloks" }, hero: ["headline"], page: { body: "bloks" } });
    space.hasStories(storyWithCard());
    space.canUpdateStories();
    const warn = vi.spyOn(getUI(), "warn");

    await apply();

    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("skipped"));
    expect(space.story(1)?.content.body).toEqual([
      {
        _uid: "card-1",
        component: "card",
        hero: [expect.objectContaining({ component: "hero", headline: "Hi" })],
      },
    ]);
  });

  it("should say a migration without ops has none, instead of blaming the space's blocks", async () => {
    space.hasMigrations(["0001-card", defineMigration([])]);
    space.hasBlocks({ card: ["title"], page: ["body"] });
    space.hasStories(storyWithCard());
    space.canUpdateStories();
    const info = vi.spyOn(getUI(), "info");

    await apply();

    expect(space.writes).toEqual([]);
    expect(info).toHaveBeenCalledWith("0001-card: has no ops yet, so nothing was applied.");
    expect(info).not.toHaveBeenCalledWith(expect.stringContaining("Push the schema"));
  });

  it("should record a first run that changes nothing, so the migration is no longer pending", async () => {
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(
      storyWithCard({
        content: {
          _uid: "root",
          component: "page",
          body: [{ _uid: "card-1", component: "card", headline: "Hi" }],
        },
      }),
    );
    space.canUpdateStories();

    await apply();
    await apply();
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    await migrationsCommand.parseAsync([
      "node",
      "test",
      "list",
      "--pending",
      "--space",
      DEFAULT_SPACE,
    ]);

    expect(space.writes).toEqual([]);
    expect(journalEntries()).toEqual([expect.objectContaining({ stories: 0, blocks: 0 })]);
    expect(stdout).not.toHaveBeenCalled();
  });

  describe("when the space's blocks can't be listed", () => {
    const failsToListBlocks = () =>
      server.use(
        http.get(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components`, () =>
          HttpResponse.json({ error: "Internal Server Error" }, { status: 500 }),
        ),
      );

    it("should apply nothing and say the ops couldn't be checked", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasStories(storyWithCard());
      space.canUpdateStories();
      failsToListBlocks();

      await apply();

      expect(space.writes).toEqual([]);
      expect(journalEntries()).toEqual([]);
      expect(error.mock.calls.flat().join("\n")).toContain(
        "Could not list the space's blocks, so no migration was applied. Every op of a content migration is checked against them first, so one a later schema push superseded doesn't undo that push. Run the command again.",
      );
      expect(process.exitCode).toBe(1);
    });

    it("should not need them for a migration without ops", async () => {
      space.hasMigrations(["0001-card", defineMigration([])]);
      failsToListBlocks();
      const info = vi.spyOn(getUI(), "info");
      process.exitCode = undefined;

      await apply();

      expect(info).toHaveBeenCalledWith("0001-card: has no ops yet, so nothing was applied.");
      expect(process.exitCode).toBeUndefined();
    });
  });

  describe("a first run that changes nothing", () => {
    const migrated = storyWithCard({
      id: 2,
      slug: "post",
      full_slug: "blog/post",
      content: {
        _uid: "root",
        component: "page",
        body: [{ _uid: "card-1", component: "card", headline: "Hi" }],
      },
    });

    it("should be recorded as partial and stay pending when --starts-with left stories out", async () => {
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasStories(storyWithCard(), migrated);
      space.canUpdateStories();
      const info = vi.spyOn(getUI(), "info");

      await apply("--starts-with", "blog/");

      expect(journalEntries()).toEqual([expect.objectContaining({ stories: 0, partial: true })]);
      expect(info).toHaveBeenCalledWith(
        expect.stringMatching(
          /^0001-rename-card-title: changed no stories, recorded as .+\. It stays pending, since it ran only on the stories --starts-with or --query selected\.$/,
        ),
      );
      expect(await pending()).toBe("0001-rename-card-title\n");
    });

    it("should be recorded as partial and stay pending when a story it matched couldn't be read", async () => {
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasStories(storyWithCard(), migrated);
      space.canUpdateStories();
      space.failsToReadStory(1);
      const info = vi.spyOn(getUI(), "info");

      await apply();

      expect(journalEntries()).toEqual([expect.objectContaining({ stories: 0, partial: true })]);
      expect(info).toHaveBeenCalledWith(
        expect.stringMatching(
          /It stays pending, since some stories it matched couldn't be read\.$/,
        ),
      );
      expect(await pending()).toBe("0001-rename-card-title\n");
      expect(process.exitCode).toBe(2);
    });
  });

  describe("a run that leaves stories out", () => {
    const blogPost = () => storyWithCard({ id: 2, slug: "post", full_slug: "blog/post" });

    it("should be recorded as partial and stay pending", async () => {
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasStories(storyWithCard(), blogPost());
      space.canUpdateStories();
      const info = vi.spyOn(getUI(), "info");

      await apply("--starts-with", "blog/");

      expect(journalEntries()).toEqual([expect.objectContaining({ stories: 1, partial: true })]);
      expect(info).toHaveBeenCalledWith(
        expect.stringMatching(
          /^0001-rename-card-title: changed 1 story \(1 block\), recorded as .+\. It stays pending, since it ran only on the stories --starts-with or --query selected\.$/,
        ),
      );
      expect(await pending()).toBe("0001-rename-card-title\n");
    });

    it("should no longer be pending once a run covered every story", async () => {
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasStories(storyWithCard(), blogPost());
      space.canUpdateStories();

      await apply("--starts-with", "blog/");
      await apply();

      expect(space.writes.map((write) => write.id)).toEqual([2, 1]);
      expect(await pending()).toBe("");
    });

    it("should be rolled back like any other run", async () => {
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasStories(storyWithCard(), blogPost());
      space.canUpdateStories();
      await apply("--starts-with", "blog/");

      await migrationsCommand.parseAsync(["node", "test", "rollback", "--space", DEFAULT_SPACE]);

      expect(space.story(2)?.content.body).toEqual([
        { _uid: "card-1", component: "card", title: "Hi" },
      ]);
      expect(journalEntries()).toEqual([expect.objectContaining({ undoneAt: expect.any(String) })]);
    });
  });

  it("should alter a field a later migration split, in stories that still hold it", async () => {
    space.hasMigrations(
      [
        "0001-trim-name",
        defineMigration([
          alterField({ block: "card", field: "name" }, (name) => String(name).trim()),
        ]),
      ],
      [
        "0002-split-name",
        defineMigration([
          splitField({ block: "card", field: "name", into: ["first", "last"] }, (name) =>
            String(name).split(" "),
          ),
        ]),
      ],
    );
    space.hasBlocks({ card: ["first", "last"] });
    space.hasStories(
      storyWithCard({
        content: {
          _uid: "root",
          component: "page",
          body: [{ _uid: "card-1", component: "card", name: " Ada Lovelace " }],
        },
      }),
    );
    space.canUpdateStories();

    await apply();

    expect(space.story(1)?.content.body).toEqual([
      { _uid: "card-1", component: "card", first: "Ada", last: "Lovelace" },
    ]);
  });

  it("should keep a field a later schema change added back", async () => {
    space.hasMigrations([
      "0001-remove-accent",
      defineMigration([removeField({ block: "card", field: "accent" })]),
    ]);
    space.hasBlocks({ card: ["title", "accent"] });
    space.hasStories(
      storyWithCard({
        content: {
          _uid: "root",
          component: "page",
          body: [{ _uid: "card-1", component: "card", title: "Hi", accent: "green" }],
        },
      }),
    );
    space.canUpdateStories();

    await apply();

    expect(space.writes).toEqual([]);
    expect(space.story(1)?.content.body).toEqual([
      { _uid: "card-1", component: "card", title: "Hi", accent: "green" },
    ]);
  });

  it("should keep a field a later schema change added back after a merge", async () => {
    space.hasMigrations([
      "0001-merge-name",
      defineMigration([
        mergeFields({ block: "card", fields: ["first", "last"], into: "name" }, (values) =>
          values.join(" "),
        ),
      ]),
    ]);
    space.hasBlocks({ card: ["name", "first"] });
    space.hasStories(
      storyWithCard({
        content: {
          _uid: "root",
          component: "page",
          body: [{ _uid: "card-1", component: "card", name: "Ada Lovelace", first: "Ada" }],
        },
      }),
    );
    space.canUpdateStories();

    await apply();

    expect(space.writes).toEqual([]);
  });

  it("should skip a coercion to a type the field no longer has", async () => {
    space.hasMigrations(
      [
        "0001-price-to-number",
        defineMigration([coerceField({ block: "card", field: "price", to: "number" })]),
      ],
      [
        "0002-price-to-text",
        defineMigration([coerceField({ block: "card", field: "price", to: "string" })]),
      ],
    );
    space.hasBlocks({ card: { price: "text" } });
    space.hasStories(
      storyWithCard({
        content: {
          _uid: "root",
          component: "page",
          body: [{ _uid: "card-1", component: "card", price: "about 5 EUR" }],
        },
      }),
    );
    space.canUpdateStories();
    const warn = vi.spyOn(getUI(), "warn");
    process.exitCode = undefined;

    await apply();

    expect(space.writes).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'coerceField card.price skipped: the card block in the space has "price" as a text field.',
      ),
    );
    expect(process.exitCode).toBeUndefined();
  });

  it("should not backfill a field a later push added back with another type", async () => {
    space.hasMigrations(
      [
        "0001-add-noindex",
        defineMigration([addField({ block: "page", field: "noindex" }, () => false)]),
      ],
      ["0002-remove-noindex", defineMigration([removeField({ block: "page", field: "noindex" })])],
    );
    space.hasBlocks({ page: { body: "bloks", noindex: "text" } });
    space.hasStories(storyWithCard());
    space.canUpdateStories();
    const warn = vi.spyOn(getUI(), "warn");

    await apply();

    expect(space.writes).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'addField page.noindex skipped: the page block in the space has "noindex" as a text field.',
      ),
    );
  });

  it("should skip every op filling a field that has another type now", async () => {
    space.hasMigrations([
      "0001-require-noindex",
      defineMigration([
        addField({ block: "page", field: "noindex" }, () => false),
        alterField({ block: "page", field: "noindex" }, (value, { language }) =>
          language === undefined && value === null ? false : undefined,
        ),
      ]),
    ]);
    space.hasBlocks({ page: { body: "bloks", noindex: "text" } });
    space.hasStories(
      storyWithCard({ content: { _uid: "root", component: "page", body: [], noindex: null } }),
    );
    space.canUpdateStories();
    const warn = vi.spyOn(getUI(), "warn");

    await apply();

    expect(space.writes).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'alterField page.noindex skipped: the page block in the space has "noindex" as a text field.',
      ),
    );
  });

  it("should check earlier ops again once a later op writing the same field is skipped", async () => {
    space.hasMigrations([
      "0001-featured",
      defineMigration([
        renameField({ block: "card", field: "title", to: "headline" }),
        addField({ block: "card", field: "title" }, (block) => block.headline !== undefined),
        coerceField({ block: "card", field: "title", to: "boolean" }),
      ]),
    ]);
    space.hasBlocks({ card: ["title", "headline"], page: { body: "bloks" } });
    space.hasStories(storyWithCard());
    space.canUpdateStories();

    await apply();

    expect(space.writes).toEqual([]);
  });

  it("should check an op on a field a later addField of the same migration backfills", async () => {
    space.hasMigrations([
      "0001-featured",
      defineMigration([
        coerceField({ block: "card", field: "title", to: "boolean" }),
        addField({ block: "card", field: "title" }, (block) => block.component === "card"),
      ]),
    ]);
    space.hasBlocks({ card: ["title"], page: { body: "bloks" } });
    space.hasStories(
      storyWithCard({
        content: {
          _uid: "root",
          component: "page",
          body: [{ _uid: "card-1", component: "card", title: "true" }],
        },
      }),
    );
    space.canUpdateStories();

    await apply();

    expect(space.writes).toEqual([]);
  });

  it("should still remove a field and add it back in one migration when the space holds it", async () => {
    space.hasMigrations([
      "0001-reset-accent",
      defineMigration([
        removeField({ block: "card", field: "accent" }),
        addField({ block: "card", field: "accent" }, () => "green"),
      ]),
    ]);
    space.hasBlocks({ card: ["title", "accent"], page: { body: "bloks" } });
    space.hasStories(storyWithCard());
    space.canUpdateStories();
    const warn = vi.spyOn(getUI(), "warn");

    await apply();

    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("skipped"));
  });

  it("should check the ops on a block the migration renames against the block's new name", async () => {
    space.hasMigrations([
      "0001-card-to-teaser",
      defineMigration([
        renameBlock({ block: "card", to: "teaser" }),
        addField({ block: "card", field: "noindex" }, () => false),
      ]),
    ]);
    space.hasBlocks({ teaser: { title: "text", noindex: "text" }, page: { body: "bloks" } });
    space.hasStories(storyWithCard());
    space.canUpdateStories();
    const warn = vi.spyOn(getUI(), "warn");

    await apply();

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'addField card.noindex skipped: the teaser block in the space has "noindex" as a text field.',
      ),
    );
    expect(space.story(1)?.content.body).toEqual([
      { _uid: "card-1", component: "teaser", title: "Hi" },
    ]);
  });

  it("should say in one line that a migration it ran before was superseded", async () => {
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasBlocks({ card: ["headline"], page: { body: "bloks" } });
    space.hasStories(storyWithCard());
    space.canUpdateStories();
    await apply();
    space.hasBlocks({ card: ["heading"], page: { body: "bloks" } });
    const warn = vi.spyOn(getUI(), "warn");
    const info = vi.spyOn(getUI(), "info");

    await apply();

    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("skipped"));
    expect(info).toHaveBeenCalledWith(
      "0001-rename-card-title: superseded by a later schema change; nothing to do.",
    );
  });

  it("should name both fields of a rename it skips", async () => {
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasBlocks({ card: ["title", "headline"], page: { body: "bloks" } });
    space.hasStories(storyWithCard());
    space.canUpdateStories();
    const warn = vi.spyOn(getUI(), "warn");

    await apply();

    expect(warn).toHaveBeenCalledWith(
      '0001-rename-card-title: renameField card.title → headline skipped: the card block in the space has the field "title" again.',
    );
  });

  it("should skip renaming a block while the space holds a block by its old name", async () => {
    space.hasMigrations(["0001-card-to-teaser", renameCardToTeaser]);
    space.hasBlocks({ card: ["title"], teaser: ["title"], page: { body: "bloks" } });
    space.hasStories(storyWithCard());
    space.canUpdateStories();
    const warn = vi.spyOn(getUI(), "warn");

    await apply();

    expect(space.writes).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      "0001-card-to-teaser: renameBlock card → teaser skipped: the space has a card block again.",
    );
  });

  it("should rename a block in the stories left on its old name", async () => {
    space.hasMigrations(["0001-card-to-teaser", renameCardToTeaser]);
    space.hasBlocks({ teaser: ["title"], page: { body: "bloks" } });
    space.hasStories(storyWithCard());
    space.canUpdateStories();

    await apply();

    expect(space.story(1)?.content.body).toEqual([
      { _uid: "card-1", component: "teaser", title: "Hi" },
    ]);
  });

  it.each<[string, string | boolean | string[]]>([
    ["option", false],
    ["bloks", "none"],
    ["richtext", []],
  ])(
    "should not backfill a field of type %s with a value it doesn't store",
    async (type, value) => {
      space.hasMigrations([
        "0001-add-extra",
        defineMigration([addField({ block: "page", field: "extra" }, () => value)]),
      ]);
      space.hasBlocks({ page: { body: "bloks", extra: type } });
      space.hasStories(storyWithCard());
      space.canUpdateStories();

      await apply();

      expect(space.writes).toEqual([]);
    },
  );

  it("should backfill a field of a type the check doesn't know", async () => {
    space.hasMigrations([
      "0001-add-extra",
      defineMigration([addField({ block: "page", field: "extra" }, () => false)]),
    ]);
    space.hasBlocks({ page: { body: "bloks", extra: "custom" } });
    space.hasStories(storyWithCard());
    space.canUpdateStories();

    await apply();

    expect(space.story(1)?.content).toMatchObject({ extra: false });
  });

  it("should backfill a field with a value that fits its type", async () => {
    space.hasMigrations([
      "0001-add-noindex",
      defineMigration([addField({ block: "page", field: "noindex" }, () => false)]),
    ]);
    space.hasBlocks({ page: { body: "bloks", noindex: "boolean" } });
    space.hasStories(storyWithCard());
    space.canUpdateStories();

    await apply();

    expect(space.story(1)?.content).toMatchObject({ noindex: false });
  });

  it("should coerce a field whose type the check can't compare with the coercion", async () => {
    space.hasMigrations([
      "0001-size-to-string",
      defineMigration([coerceField({ block: "card", field: "size", to: "string" })]),
    ]);
    space.hasBlocks({ card: { size: "option" } });
    space.hasStories(
      storyWithCard({
        content: {
          _uid: "root",
          component: "page",
          body: [{ _uid: "card-1", component: "card", size: 3 }],
        },
      }),
    );
    space.canUpdateStories();

    await apply();

    expect(space.story(1)?.content.body).toEqual([
      { _uid: "card-1", component: "card", size: "3" },
    ]);
  });

  it("should apply migrations in the order of their numeric prefix", async () => {
    space.hasMigrations(
      ["10-rename-teaser-title", renameTeaserTitle],
      ["9-rename-card-to-teaser", renameCardToTeaser],
    );
    space.hasStories(storyWithCard());
    space.canUpdateStories();

    await apply();

    expect(space.story(1)?.content.body).toEqual([
      { _uid: "card-1", component: "teaser", headline: "Hi" },
    ]);
  });

  it("should apply only the named migration", async () => {
    space.hasMigrations(
      ["0001-rename-card-title", renameCardTitle],
      ["0002-rename-card-to-teaser", renameCardToTeaser],
    );
    space.hasStories(storyWithCard());
    space.canUpdateStories();

    await apply("0002-rename-card-to-teaser");

    expect(space.story(1)?.content.body).toEqual([
      { _uid: "card-1", component: "teaser", title: "Hi" },
    ]);
  });

  it("should fail when no migration has the given name and name the ones there are", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithCard());

    await apply("0002-other");

    expect(space.writes).toEqual([]);
    expect(process.exitCode).toBe(2);
    expect(error.mock.calls.flat().join("\n")).toContain(
      "Available content migrations: 0001-rename-card-title.",
    );
  });

  it("should accept the migration's filename as its name", async () => {
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithCard());
    space.canUpdateStories();

    await apply("0001-rename-card-title.ts");

    expect(space.writes).toHaveLength(1);
  });

  it("should apply the named migration when another migration file is broken", async () => {
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    vol.fromJSON({ [`${MIGRATIONS_DIRECTORY}/0002-broken.ts`]: "export default 42;" });
    space.hasStories(storyWithCard());
    space.canUpdateStories();

    await apply("0001-rename-card-title");

    expect(space.writes).toHaveLength(1);
    expect(process.exitCode).toBeUndefined();
  });

  it("should not apply schema snapshots that sit beside the migrations as migrations", async () => {
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    hasSnapshot("0001-rename-card-title", cardBlock);
    space.hasStories(storyWithCard());
    space.canUpdateStories();

    await apply();

    expect(space.writes).toHaveLength(1);
    expect(process.exitCode).toBeUndefined();
  });

  it("should warn about migration files whose name doesn't match the pattern and run the others", async () => {
    const warn = vi.spyOn(getUI(), "warn");
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    hasSnapshot("0001-rename-card-title", cardBlock);
    vol.fromJSON({
      [`${MIGRATIONS_DIRECTORY}/hello.ts`]: "export default {};",
      [`${MIGRATIONS_DIRECTORY}/0002-Rename-Card.ts`]: "export default {};",
      [`${MIGRATIONS_DIRECTORY}/types.d.ts`]: "export {};",
      [`${MIGRATIONS_DIRECTORY}/.gitignore`]: "*",
    });
    space.hasStories(storyWithCard());
    space.canUpdateStories();

    await apply();

    expect(space.writes).toHaveLength(1);
    const warnings = warn.mock.calls.map(([message]) => message);
    expect(warnings).toContain(
      "These files don't run, because their names don't match the content migration pattern <number>-<name>.ts, .js, or .mjs: 0002-Rename-Card.ts, hello.ts. <name> holds lowercase letters, digits, and hyphens, for example 0001-rename-card-title.ts.",
    );
    expect(warnings.filter((message) => message?.includes("don't run"))).toHaveLength(1);
  });

  it("should warn about a misnamed migration file when listing runs", async () => {
    const warn = vi.spyOn(getUI(), "warn");
    vol.fromJSON({ [`${MIGRATIONS_DIRECTORY}/hello.ts`]: "export default {};" });

    await migrationsCommand.parseAsync(["node", "test", "list", "--space", DEFAULT_SPACE]);

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(
        "match the content migration pattern <number>-<name>.ts, .js, or .mjs: hello.ts.",
      ),
    );
  });

  it("should record the run so it can be listed and rolled back", async () => {
    const info = vi.spyOn(getUI(), "info");
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithCard());
    space.canUpdateStories();

    await apply();
    await migrationsCommand.parseAsync(["node", "test", "list", "--space", DEFAULT_SPACE]);

    expect(journalEntries()).toMatchObject([
      { space: DEFAULT_SPACE, migration: "0001-rename-card-title", stories: 1, blocks: 1 },
    ]);
    expect(info).toHaveBeenLastCalledWith(
      expect.stringMatching(/-0001-rename-card-title {2}1 story, 1 block$/),
    );
  });

  it("should list the recorded runs without a login", async () => {
    const info = vi.spyOn(getUI(), "info");
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithCard());
    space.canUpdateStories();
    await apply();
    session().state = loggedOutSessionState();

    try {
      await migrationsCommand.parseAsync(["node", "test", "list", "--space", DEFAULT_SPACE]);
    } finally {
      session().state = loggedInSessionState();
    }

    expect(process.exitCode).toBeUndefined();
    expect(info).toHaveBeenLastCalledWith(expect.stringContaining("0001-rename-card-title"));
  });

  it("should neither write nor record anything on a dry run", async () => {
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithCard());

    await apply("--dry-run");

    expect(space.writes).toEqual([]);
    expect(journalEntries()).toEqual([]);
  });

  it("should report under a dry run what a real run does, including for a migration that matches only what an earlier one produced", async () => {
    const info = vi.spyOn(getUI(), "info");
    const list = vi.spyOn(getUI(), "list");
    space.hasMigrations(
      ["0001-rename-card-to-teaser", renameCardToTeaser],
      ["0002-rename-teaser-title", renameTeaserTitle],
    );
    space.hasStories(storyWithCard());
    space.canUpdateStories();

    await apply("--dry-run");

    expect(info.mock.calls.map(([message]) => message)).toEqual([
      "0001-rename-card-to-teaser: would change 1 story (1 block).",
      "0002-rename-teaser-title: would change 1 story (1 block).",
    ]);
    expect(list).toHaveBeenCalledWith(["home: 1 block"]);
    info.mockClear();

    await apply();

    expect(space.writes).toHaveLength(1);
    expect(info.mock.calls.map(([message]) => message)).toEqual([
      expect.stringMatching(
        /^0001-rename-card-to-teaser: changed 1 story \(1 block\), recorded as /,
      ),
      expect.stringMatching(/^0002-rename-teaser-title: changed 1 story \(1 block\), recorded as /),
    ]);
  });

  it("should read and write each story once across migrations, and let later migrations see what earlier ones changed", async () => {
    space.hasMigrations(
      ["0001-rename-card-title", renameCardTitle],
      ["0002-rename-card-to-teaser", renameCardToTeaser],
    );
    space.hasStories(storyWithCard(), storyWithCard({ id: 2, slug: "about", full_slug: "about" }));
    space.canUpdateStories();

    await apply();

    expect(space.reads.toSorted()).toEqual([1, 2]);
    expect(space.writes.map(({ id }) => id)).toEqual([1, 2]);
    expect(space.story(1)?.content.body).toEqual([
      { _uid: "card-1", component: "teaser", headline: "Hi" },
    ]);
  });

  it("should publish a story several migrations changed in one write, decided by the state it was read in", async () => {
    space.hasMigrations(
      ["0001-rename-card-title", renameCardTitle],
      ["0002-rename-card-to-teaser", renameCardToTeaser],
    );
    space.hasStories(storyWithCard({ published: true, unpublished_changes: true }));
    space.canUpdateStories();

    await apply("--publish", "published-with-changes");

    expect(space.writes.map(({ id, publish }) => ({ id, publish }))).toEqual([
      { id: 1, publish: true },
    ]);
  });

  it("should record a run per migration for a story written once, so each rolls back, newest first", async () => {
    space.hasMigrations(
      ["0001-rename-card-title", renameCardTitle],
      ["0002-rename-card-to-teaser", renameCardToTeaser],
    );
    space.hasStories(storyWithCard({ published: true, unpublished_changes: false }));
    space.canUpdateStories();
    const rollback = () =>
      migrationsCommand.parseAsync(["node", "test", "rollback", "--space", DEFAULT_SPACE]);

    await apply("--publish", "published");

    expect(space.writes).toHaveLength(1);
    expect(journalEntries()).toMatchObject([
      { migration: "0001-rename-card-title", stories: 1 },
      { migration: "0002-rename-card-to-teaser", stories: 1 },
    ]);

    space.writes.length = 0;
    await rollback();
    expect(space.story(1)?.content.body).toEqual([
      { _uid: "card-1", component: "card", headline: "Hi" },
    ]);
    await rollback();
    expect(space.story(1)?.content.body).toEqual([
      { _uid: "card-1", component: "card", title: "Hi" },
    ]);
    expect(space.writes.map(({ publish }) => publish)).toEqual([true, true]);
  });

  it("should leave a story whose single write failed out of every migration's run", async () => {
    const warn = vi.spyOn(getUI(), "warn");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    space.hasMigrations(
      ["0001-rename-card-title", renameCardTitle],
      ["0002-rename-card-to-teaser", renameCardToTeaser],
    );
    space.hasStories(storyWithCard(), storyWithCard({ id: 2, slug: "about", full_slug: "about" }));
    space.canUpdateStories();
    server.use(
      http.put(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/stories/2`, () =>
        HttpResponse.json({ error: "Unprocessable Entity" }, { status: 422 }),
      ),
    );

    await apply();

    expect(journalEntries()).toMatchObject([{ stories: 1 }, { stories: 1 }]);
    expect(
      warn.mock.calls.filter(([message]) => /could not be written/.test(message ?? "")),
    ).toHaveLength(1);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("1 story could not be read or written"),
    );
  });

  it("should read stories concurrently, within a bound", async () => {
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(
      ...Array.from({ length: 30 }, (_, index) =>
        storyWithCard({ id: index + 1, slug: `story-${index}`, full_slug: `story-${index}` }),
      ),
    );
    space.delaysReads(5);
    space.canUpdateStories();

    await apply();

    expect(space.writes).toHaveLength(30);
    expect(space.maxConcurrentReads()).toBeGreaterThan(1);
    expect(space.maxConcurrentReads()).toBeLessThan(30);
  });

  it("should refuse a story that already contains repeated block ids and fail when nothing was written", async () => {
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithRepeatedIds());
    space.canUpdateStories();

    await apply();

    expect(space.writes).toEqual([]);
    expect(journalEntries()).toEqual([expect.objectContaining({ stories: 0, partial: true })]);
    expect(process.exitCode).toBe(2);
  });

  it("should list each refused op of a story on its own line", async () => {
    const warn = vi.spyOn(getUI(), "warn");
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(
      storyWithCard({
        content: {
          _uid: "root",
          component: "page",
          body: [
            { _uid: "card-1", component: "card", title: "Hi", headline: "Taken" },
            { _uid: "card-2", component: "card", title: "Ho", headline: "Taken" },
          ],
        },
      }),
    );
    space.canUpdateStories();

    await apply();

    const refusal = warn.mock.calls.map(([message]) => message).find((m) => m?.includes("home"));
    expect(refusal?.split("\n")).toEqual([
      expect.stringMatching(/home.*:$/),
      expect.stringMatching(/^ {2}- op 0 \(renameField\) on block card-1 was refused: /),
      expect.stringMatching(/^ {2}- op 0 \(renameField\) on block card-2 was refused: /),
    ]);
  });

  describe("translations of split fields", () => {
    const splitCardPrice = defineMigration([
      splitField({ block: "card", field: "price", into: ["amount", "currency"] }, (price) =>
        String(price).split(" "),
      ),
    ]);
    const cardWithPrice = () =>
      storyWithCard({
        content: {
          _uid: "root",
          component: "page",
          body: [
            {
              _uid: "card-1",
              component: "card",
              price: "1000 EUR",
              price__i18n__de: "1000 Euro",
            },
          ],
        },
      });

    it("should write no translations to a target field the space doesn't translate", async () => {
      space.hasMigrations(["0001-split-card-price", splitCardPrice]);
      space.hasBlocks({
        card: { amount: "number", currency: { type: "text", translatable: true } },
      });
      space.hasStories(cardWithPrice());
      space.canUpdateStories();

      await apply();

      expect(space.story(1)?.content.body).toEqual([
        {
          _uid: "card-1",
          component: "card",
          amount: "1000",
          currency: "EUR",
          currency__i18n__de: "Euro",
        },
      ]);
    });
  });

  it("should record the stories it wrote and fail when it refused others", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithCard(), storyWithRepeatedIds(2));
    space.canUpdateStories();

    await apply();

    expect(space.writes.map((write) => write.id)).toEqual([1]);
    expect(journalEntries()).toMatchObject([{ stories: 1 }]);
    expect(process.exitCode).toBe(2);
    expect(error.mock.calls.flat().join("\n")).toContain("0001-rename-card-title refused 1 story");
  });

  it("should fail when a migration refuses a story and the others are already migrated", async () => {
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(
      storyWithRepeatedIds(1),
      storyWithCard({
        id: 2,
        slug: "about",
        full_slug: "about",
        content: {
          _uid: "root-2",
          component: "page",
          body: [{ _uid: "card-2", component: "card", headline: "Hi" }],
        },
      }),
    );
    space.canUpdateStories();

    await apply();

    expect(space.writes).toEqual([]);
    expect(process.exitCode).toBe(2);
  });

  it("should count a write that got no response but landed, published, as written", async () => {
    const warn = vi.spyOn(getUI(), "warn");
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithCard({ published: true }));
    space.canUpdateStories();
    const updateStory = storyActions.updateStory;
    vi.spyOn(storyActions, "updateStory").mockImplementationOnce(async (...args) => {
      await updateStory(...args);
      throw new APIError("generic", "update_story");
    });
    process.exitCode = undefined;

    await apply("--publish", "all");

    expect(space.story(1)).toEqual(
      expect.objectContaining({ published: true, unpublished_changes: false }),
    );
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("publishing it failed"));
    expect(process.exitCode).toBeUndefined();
    expect(journalEntries()).toEqual([expect.objectContaining({ stories: 1 })]);
  });

  it("should repeat a write that got no response and did not land", async () => {
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithCard());
    space.canUpdateStories();
    vi.spyOn(storyActions, "updateStory").mockRejectedValueOnce(
      new APIError("generic", "update_story"),
    );
    process.exitCode = undefined;

    await apply();

    expect(space.writes).toHaveLength(1);
    expect(process.exitCode).toBeUndefined();
  });

  it("should fail when one of several migrations refused every story it matched", async () => {
    space.hasMigrations(
      ["0001-rename-card-title", renameCardTitle],
      [
        "0002-rename-hero-title",
        defineMigration([renameField({ block: "hero", field: "title", to: "headline" })]),
      ],
    );
    space.hasStories(
      storyWithRepeatedIds(1),
      storyWithCard({
        id: 2,
        slug: "about",
        full_slug: "about",
        content: {
          _uid: "root-2",
          component: "page",
          body: [{ _uid: "hero-1", component: "hero", title: "Hi" }],
        },
      }),
    );
    space.canUpdateStories();

    await apply();

    expect(space.writes.map((write) => write.id)).toEqual([2]);
    expect(process.exitCode).toBe(2);
  });

  it("should fail when a migration refuses the story it matched but changes one an earlier migration produced its blocks in", async () => {
    space.hasMigrations(
      ["0001-rename-card-to-teaser", renameCardToTeaser],
      ["0002-rename-teaser-title", renameTeaserTitle],
    );
    space.hasStories(
      storyWithCard(),
      storyWithCard({
        id: 2,
        slug: "repeated-teasers",
        full_slug: "repeated-teasers",
        content: {
          _uid: "root-2",
          component: "page",
          body: [
            { _uid: "dup", component: "teaser", title: "one" },
            { _uid: "dup", component: "teaser", title: "two" },
          ],
        },
      }),
    );
    space.canUpdateStories();

    await apply();

    expect(space.story(1)?.content.body).toEqual([
      { _uid: "card-1", component: "teaser", headline: "Hi" },
    ]);
    expect(space.writes.map((write) => write.id)).toEqual([1]);
    expect(process.exitCode).toBe(2);
  });

  it("should record nothing and fail when every write failed", async () => {
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithCard());
    space.failsToUpdateStories();

    await apply();

    expect(journalEntries()).toEqual([]);
    expect(process.exitCode).toBe(2);
  });

  it("should record the run before the first write, so a run that stops partway can be rolled back", async () => {
    const recordedAtWrite: number[] = [];
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithCard());
    space.canUpdateStories(() => recordedAtWrite.push(journalEntries().length));

    await apply();

    expect(recordedAtWrite).toEqual([1]);
  });

  it("should list a run that stopped before it finished as interrupted", async () => {
    const info = vi.spyOn(getUI(), "info");
    let journalAtWrite: Record<string, string | null> = {};
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithCard());
    space.canUpdateStories(() => {
      journalAtWrite = Object.fromEntries(
        Object.entries(vol.toJSON()).filter(([file]) => file.includes("/rollbacks/")),
      );
    });
    const list = () =>
      migrationsCommand.parseAsync(["node", "test", "list", "--space", DEFAULT_SPACE]);

    await apply();
    await list();

    expect(info).toHaveBeenLastCalledWith(expect.stringMatching(/1 story, 1 block$/));

    vol.fromJSON(journalAtWrite);
    await list();

    expect(info).toHaveBeenCalledWith(
      expect.stringMatching(/1 story, 1 block {2}\(interrupted\)$/),
    );
    expect(info).toHaveBeenLastCalledWith("Pending on this machine: 0001-rename-card-title");
  });

  it("should record only the stories that were written when some writes failed, and fail", async () => {
    const warn = vi.spyOn(getUI(), "warn");
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithCard(), storyWithCard({ id: 2, slug: "about", full_slug: "about" }));
    space.canUpdateStories();
    server.use(
      http.put(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/stories/2`, () =>
        HttpResponse.json({ error: "Unprocessable Entity" }, { status: 422 }),
      ),
    );

    await apply();

    expect(journalEntries()).toMatchObject([{ stories: 1 }]);
    expect(process.exitCode).toBe(2);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^.*about.* could not be written: /));
  });

  it("should migrate the other stories and fail when one story could not be read", async () => {
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithCard(), storyWithCard({ id: 2, slug: "about", full_slug: "about" }));
    space.canUpdateStories();
    space.failsToReadStory(1);

    await apply();

    expect(space.writes.map((write) => write.id)).toEqual([2]);
    expect(process.exitCode).toBe(2);
  });

  it("should record nothing for a re-run that changes no story, and say so on a dry run too", async () => {
    const info = vi.spyOn(getUI(), "info");
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithCard());
    space.canUpdateStories();
    await apply();
    info.mockClear();

    await apply("--dry-run");
    await apply();

    expect(journalEntries()).toHaveLength(1);
    expect(info.mock.calls.map(([message]) => message)).toEqual([
      "0001-rename-card-title: would change no stories.",
      "0001-rename-card-title: changed no stories, so nothing was recorded.",
    ]);
  });

  describe("--schema", () => {
    it("should refuse to check several migrations against one schema", async () => {
      space.hasMigrations(
        ["0001-rename-card-title", renameCardTitle],
        ["0002-rename-card-to-teaser", renameCardToTeaser],
      );
      server.resetHandlers();

      await apply("--schema", "src/schema.ts");

      expect(space.writes).toEqual([]);
      expect(process.exitCode).toBe(2);
    });

    it("should refuse a migration naming a block the schema does not define, before reaching the API", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      schemaModule = {
        page: defineBlock({ name: "page", fields: [defineField("body", { type: "bloks" })] }),
      };
      server.resetHandlers();

      await apply("--schema", "src/schema.ts");

      expect(space.writes).toEqual([]);
      expect(process.exitCode).toBe(2);
      expect(error.mock.calls.flat().join("\n")).toContain(
        "0001-rename-card-title does not match the schema",
      );
    });

    it("should read the name-only blocks of a snapshot passed as the schema", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      space.hasMigrations([
        "0001-rename-teaser-title",
        defineMigration([renameField({ block: "teaser", field: "title", to: "headline" })]),
      ]);
      schemaModule = {
        teaser: defineBlock({ name: "teaser", fields: [] }),
        nameOnlyBlocks: ["teaser"],
      };
      server.resetHandlers();

      await apply("--schema", "0001-rename-teaser-title.before.ts");

      expect(space.writes).toEqual([]);
      expect(error.mock.calls.flat().join("\n")).toContain('Block "teaser" is listed by name only');
    });

    it("should refuse a schema entry file that exports an invalid snapshot format", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      schemaModule = { card: cardBlock, snapshotFormat: 0 };
      server.resetHandlers();

      await apply("--schema", "src/schema.ts");

      expect(space.writes).toEqual([]);
      expect(error.mock.calls.flat().join("\n")).toContain(
        "src/schema.ts is invalid: its snapshotFormat is 0, but must be 1.",
      );
    });

    it("should apply a migration the schema defines", async () => {
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasStories(storyWithCard());
      space.canUpdateStories();
      schemaModule = {
        card: defineBlock({ name: "card", fields: [defineField("title", { type: "text" })] }),
      };

      await apply("--schema", "src/schema.ts");

      expect(space.writes).toHaveLength(1);
    });
  });

  describe("schema snapshots", () => {
    it("should refuse a renameBlock onto a block its snapshot already defines, before reaching the API", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      space.hasMigrations(["0001-rename-card-to-teaser", renameCardToTeaser]);
      hasSnapshot(
        "0001-rename-card-to-teaser",
        cardBlock,
        defineBlock({ name: "teaser", fields: [defineField("headline", { type: "text" })] }),
      );
      server.resetHandlers();

      await apply();

      expect(space.writes).toEqual([]);
      expect(process.exitCode).toBe(2);
      expect(error.mock.calls.flat().join("\n")).toContain('Block "teaser" already exists');
    });

    it("should refuse wrapping children into an existing block that lacks the target field", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      space.hasMigrations(["0001-wrap-page-body", wrapPageBody]);
      hasSnapshot(
        "0001-wrap-page-body",
        pageBlock,
        defineBlock({ name: "grid", fields: [defineField("columns", { type: "bloks" })] }),
      );
      server.resetHandlers();

      await apply();

      expect(space.writes).toEqual([]);
      expect(process.exitCode).toBe(2);
      expect(error.mock.calls.flat().join("\n")).toContain('has no field "items"');
    });

    it("should check each of several migrations against its own snapshot", async () => {
      space.hasMigrations(
        ["0001-rename-card-title", renameCardTitle],
        ["0002-rename-card-to-teaser", renameCardToTeaser],
      );
      hasSnapshot("0001-rename-card-title", cardBlock);
      hasSnapshot(
        "0002-rename-card-to-teaser",
        defineBlock({ name: "card", fields: [defineField("headline", { type: "text" })] }),
      );
      space.hasStories(storyWithCard());
      space.canUpdateStories();

      await apply();

      expect(space.story(1)?.content.body).toEqual([
        { _uid: "card-1", component: "teaser", headline: "Hi" },
      ]);
      expect(process.exitCode).toBeUndefined();
    });

    it("should apply without a check and warn when a migration has no snapshot", async () => {
      const warn = vi.spyOn(getUI(), "warn");
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasStories(storyWithCard());
      space.canUpdateStories();

      await apply();

      expect(space.writes).toHaveLength(1);
      expect(warn.mock.calls.flat().join("\n")).toContain(
        "Not checked against a schema, because no .before.ts snapshot sits beside it: 0001-rename-card-title",
      );
    });

    it("should report the mismatches of every migration in one failure", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      space.hasMigrations(
        ["0001-rename-card-to-teaser", renameCardToTeaser],
        ["0002-wrap-page-body", wrapPageBody],
      );
      hasSnapshot(
        "0001-rename-card-to-teaser",
        cardBlock,
        defineBlock({ name: "teaser", fields: [defineField("headline", { type: "text" })] }),
      );
      hasSnapshot(
        "0002-wrap-page-body",
        pageBlock,
        defineBlock({ name: "grid", fields: [defineField("columns", { type: "bloks" })] }),
      );
      server.resetHandlers();

      await apply();

      const output = error.mock.calls.flat().join("\n");
      expect(output).toContain("0001-rename-card-to-teaser does not match the schema");
      expect(output).toContain("0002-wrap-page-body does not match the schema");
      expect(process.exitCode).toBe(2);
    });

    it("should refuse a renameBlock onto a block the snapshot lists by name only", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      space.hasMigrations(["0001-rename-card-to-teaser", renameCardToTeaser]);
      hasSnapshot("0001-rename-card-to-teaser", cardBlock);
      hasNameOnlyBlocks("0001-rename-card-to-teaser", "teaser");
      server.resetHandlers();

      await apply();

      expect(space.writes).toEqual([]);
      expect(error.mock.calls.flat().join("\n")).toContain('Block "teaser" already exists');
    });

    it("should warn and apply when wrapping children into a block the snapshot lists by name only", async () => {
      const warn = vi.spyOn(getUI(), "warn");
      space.hasMigrations(["0001-wrap-page-body", wrapPageBody]);
      hasSnapshot("0001-wrap-page-body", pageBlock, defineBlock({ name: "grid", fields: [] }));
      hasNameOnlyBlocks("0001-wrap-page-body", "grid");
      space.hasStories(storyWithCard());
      space.canUpdateStories();

      await apply();

      expect(space.writes).toHaveLength(1);
      expect(warn.mock.calls.flat().join("\n")).toContain(
        '0001-wrap-page-body: op 0: Block "grid" already exists but is listed by name only',
      );
    });

    it("should refuse a snapshot in a format newer than the CLI reads", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      hasSnapshot("0001-rename-card-title");
      snapshotModules["0001-rename-card-title"] = { card: cardBlock, snapshotFormat: 2 };
      server.resetHandlers();

      await apply();

      expect(space.writes).toEqual([]);
      expect(error.mock.calls.flat().join("\n")).toContain(
        `0001-rename-card-title: the schema snapshot ${MIGRATIONS_DIRECTORY}/0001-rename-card-title.before.ts has snapshot format 2, but this version of the Storyblok CLI reads up to format 1. Update the Storyblok CLI.`,
      );
      expect(process.exitCode).toBe(2);
    });

    it.each([
      ["a string", "1", '"1"'],
      ["zero", 0, "0"],
      ["a fraction", 1.5, "1.5"],
    ])("should refuse a snapshot whose format is %s", async (_, snapshotFormat, printed) => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      hasSnapshot("0001-rename-card-title");
      snapshotModules["0001-rename-card-title"] = { card: cardBlock, snapshotFormat };
      server.resetHandlers();

      await apply();

      expect(space.writes).toEqual([]);
      expect(error.mock.calls.flat().join("\n")).toContain(
        `0001-rename-card-title: the schema snapshot ${MIGRATIONS_DIRECTORY}/0001-rename-card-title.before.ts is invalid: its snapshotFormat is ${printed}, but must be 1.`,
      );
      expect(process.exitCode).toBe(2);
    });

    it("should refuse a snapshot without a format", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      hasSnapshot("0001-rename-card-title");
      snapshotModules["0001-rename-card-title"] = { card: cardBlock };
      server.resetHandlers();

      await apply();

      expect(space.writes).toEqual([]);
      expect(error.mock.calls.flat().join("\n")).toContain(
        `0001-rename-card-title: the schema snapshot ${MIGRATIONS_DIRECTORY}/0001-rename-card-title.before.ts is invalid: it doesn't export snapshotFormat.`,
      );
      expect(process.exitCode).toBe(2);
    });

    it("should refuse a snapshot whose name-only blocks aren't a list of block names", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      hasSnapshot("0001-rename-card-title", cardBlock);
      snapshotModules["0001-rename-card-title"] = {
        card: cardBlock,
        snapshotFormat: 1,
        nameOnlyBlocks: "teaser",
      };
      server.resetHandlers();

      await apply();

      expect(space.writes).toEqual([]);
      expect(error.mock.calls.flat().join("\n")).toContain(
        `0001-rename-card-title: the schema snapshot ${MIGRATIONS_DIRECTORY}/0001-rename-card-title.before.ts is invalid: its nameOnlyBlocks must be a list of block names.`,
      );
      expect(process.exitCode).toBe(2);
    });

    it("should name the migration and its snapshot when the snapshot can't be loaded", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      hasSnapshot("0001-rename-card-title");
      snapshotModules["0001-rename-card-title"] = new Error(
        "Cannot find module './schema'\nRequire stack:\n- somewhere",
      );
      server.resetHandlers();

      await apply();

      const output = error.mock.calls.flat().join("\n");
      expect(output).toContain(
        "0001-rename-card-title: the schema snapshot .storyblok/migrations/12345/0001-rename-card-title.before.ts could not be loaded: Cannot find module './schema'",
      );
      expect(output).toContain("--no-validate");
      expect(output).not.toContain("Require stack");
      expect(process.exitCode).toBe(2);
    });

    it("should report a snapshot that can't be loaded together with the mismatches of other migrations", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      space.hasMigrations(
        ["0001-rename-card-to-teaser", renameCardToTeaser],
        ["0002-rename-card-title", renameCardTitle],
      );
      hasSnapshot(
        "0001-rename-card-to-teaser",
        cardBlock,
        defineBlock({ name: "teaser", fields: [defineField("headline", { type: "text" })] }),
      );
      hasSnapshot("0002-rename-card-title");
      snapshotModules["0002-rename-card-title"] = new Error("ParseError: Unexpected token ");
      server.resetHandlers();

      await apply();

      const output = error.mock.calls.flat().join("\n");
      expect(output).toContain("0001-rename-card-to-teaser does not match the schema");
      expect(output).toContain("0002-rename-card-title: the schema snapshot");
      expect(process.exitCode).toBe(2);
    });

    it("should refuse --schema together with --no-validate", async () => {
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      server.resetHandlers();

      await apply("--schema", "src/schema.ts", "--no-validate");

      expect(space.writes).toEqual([]);
      expect(process.exitCode).toBe(2);
    });

    it("should skip the snapshot check with --no-validate", async () => {
      space.hasMigrations(["0001-rename-card-to-teaser", renameCardToTeaser]);
      hasSnapshot(
        "0001-rename-card-to-teaser",
        cardBlock,
        defineBlock({ name: "teaser", fields: [defineField("headline", { type: "text" })] }),
      );
      space.hasStories(storyWithCard());
      space.canUpdateStories();

      await apply("--no-validate");

      expect(space.writes).toHaveLength(1);
      expect(process.exitCode).toBeUndefined();
    });
  });

  describe("--releases", () => {
    const summer = { id: 7, name: "Summer campaign", released: false };
    const spring = { id: 8, name: "Spring campaign", released: false };
    const migratedCard = (uid = "card-1") => ({ _uid: uid, component: "card", headline: "Hi" });
    const pageWith = (...body: unknown[]) => ({ _uid: "root", component: "page", body });

    beforeEach(() => {
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.canUpdateStories();
    });

    it("should migrate the main content and each pending release's version of it in one run", async () => {
      space.hasStories(storyWithCard({ published: true }));
      space.hasReleases(summer, spring);
      space.hasReleaseVersion(
        7,
        1,
        pageWith({ _uid: "card-1", component: "card", title: "Summer" }),
      );
      space.hasReleaseVersion(
        8,
        1,
        pageWith({ _uid: "card-2", component: "card", title: "Spring" }),
      );

      await apply("--releases", "all", "--publish", "all");

      expect(space.writes).toEqual(
        expect.arrayContaining([
          { id: 1, content: pageWith(migratedCard()), publish: true },
          {
            id: 1,
            release: 7,
            content: pageWith({ _uid: "card-1", component: "card", headline: "Summer" }),
            publish: false,
          },
          {
            id: 1,
            release: 8,
            content: pageWith({ _uid: "card-2", component: "card", headline: "Spring" }),
            publish: false,
          },
        ]),
      );
      expect(space.writes).toHaveLength(3);
      expect(process.exitCode).toBeUndefined();
    });

    it("should migrate a story whose block only its release version holds", async () => {
      space.hasStories(storyWithCard({ content: pageWith() }));
      space.hasReleases(summer);
      space.hasReleaseVersion(7, 1, pageWith({ _uid: "card-1", component: "card", title: "Hi" }));

      await apply("--releases", "7");

      expect(space.writes).toEqual([
        { id: 1, release: 7, content: pageWith(migratedCard()), publish: false },
      ]);
    });

    it("should not add a story to a release that doesn't hold it", async () => {
      space.hasStories(storyWithCard());
      space.hasReleases(summer);
      space.hasReleaseVersion(7, 2, pageWith());

      await apply("--releases", "all");

      expect(space.writes).toEqual([{ id: 1, content: pageWith(migratedCard()), publish: false }]);
      expect(space.releaseContent(7, 1)).toBeUndefined();
    });

    it("should not add a story back to a release it left between the run's read and its write", async () => {
      const warn = vi.spyOn(getUI(), "warn");
      space.hasStories(storyWithCard());
      space.hasReleases(summer);
      space.hasReleaseVersion(7, 1, pageWith({ _uid: "card-1", component: "card", title: "Hi" }));
      space.canUpdateStories(() => space.removesFromRelease(7, 1));

      await apply("--releases", "all");

      expect(space.releaseContent(7, 1)).toBeUndefined();
      expect(space.writes).toEqual([{ id: 1, content: pageWith(migratedCard()), publish: false }]);
      expect(warn).toHaveBeenCalledWith(
        'home in release "Summer campaign" (7) was left as it is: the release no longer holds it.',
      );
      expect(process.exitCode).toBeUndefined();
    });

    it("should record the releases the run covered", async () => {
      space.hasStories(storyWithCard());
      space.hasReleases(summer);
      space.hasReleaseVersion(7, 1, pageWith({ _uid: "card-1", component: "card", title: "Hi" }));

      await apply("--releases", "all");

      expect(journalEntries()).toEqual([
        expect.objectContaining({
          migration: "0001-rename-card-title",
          releases: [{ id: 7, stories: [1] }],
          stories: 2,
        }),
      ]);
    });

    it("should report the changes per release on a dry run and write nothing", async () => {
      const info = vi.spyOn(getUI(), "info");
      const list = vi.spyOn(getUI(), "list");
      space.hasStories(storyWithCard());
      space.hasReleases(summer);
      space.hasReleaseVersion(7, 1, pageWith({ _uid: "card-1", component: "card", title: "Hi" }));

      await apply("--releases", "all", "--dry-run");

      expect(space.writes).toEqual([]);
      expect(info).toHaveBeenCalledWith(
        '0001-rename-card-title: would change 1 story (1 block) and 1 story (1 block) in release "Summer campaign" (7).',
      );
      expect(list).toHaveBeenCalledWith([
        "home: 1 block",
        'home in release "Summer campaign" (7): 1 block',
      ]);
    });

    it("should refuse while a release it doesn't select is pending, naming only that release", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      space.hasStories(storyWithCard());
      space.hasReleases(summer, spring);

      await apply("--releases", "7");

      expect(space.writes).toEqual([]);
      expect(process.exitCode).toBe(2);
      const output = error.mock.calls.flat().join("\n");
      expect(output).toContain("Spring campaign (8)");
      expect(output).not.toContain("Summer campaign (7)");
      expect(output).toContain("add it to --releases");
    });

    it("should run with the releases it doesn't select when --allow-pending-releases is passed", async () => {
      space.hasStories(storyWithCard());
      space.hasReleases(summer, spring);
      space.hasReleaseVersion(7, 1, pageWith({ _uid: "card-1", component: "card", title: "Hi" }));
      space.hasReleaseVersion(8, 1, pageWith({ _uid: "card-1", component: "card", title: "Hi" }));

      await apply("--releases", "7", "--allow-pending-releases");

      expect(space.writes.map((write) => write.release)).toEqual([undefined, 7]);
    });

    it.each([
      ["a release that isn't pending", "8", "Release 8 isn't pending in space"],
      ["a value that isn't a release id", "summer", 'Invalid --releases "summer"'],
    ])("should refuse %s before writing anything", async (_, value, message) => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      space.hasStories(storyWithCard());
      space.hasReleases(summer, { ...spring, released: true });

      await apply("--releases", value);

      expect(space.writes).toEqual([]);
      expect(process.exitCode).toBe(2);
      expect(error.mock.calls.flat().join("\n")).toContain(message);
    });

    it("should migrate the main content when no release is pending", async () => {
      const info = vi.spyOn(getUI(), "info");
      space.hasStories(storyWithCard());

      await apply("--releases", "all");

      expect(space.writes).toEqual([{ id: 1, content: pageWith(migratedCard()), publish: false }]);
      expect(info).toHaveBeenCalledWith(
        `Space ${DEFAULT_SPACE} has no pending releases, so only the main content is migrated.`,
      );
    });

    it("should keep the release's content migrated once the release is deployed", async () => {
      space.hasStories(storyWithCard());
      space.hasReleases(summer);
      space.hasReleaseVersion(
        7,
        1,
        pageWith({ _uid: "card-1", component: "card", title: "Later" }),
      );

      await apply("--releases", "all");
      space.deploysRelease(7);

      expect(space.story(1)?.content).toEqual(
        pageWith({ _uid: "card-1", component: "card", headline: "Later" }),
      );
    });
  });

  describe("pending releases", () => {
    it("should refuse to run while a release is pending and name it", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasStories(storyWithCard());
      space.hasReleases(
        { id: 7, name: "Summer campaign", released: false },
        { id: 8, name: "Spring campaign", released: true },
      );
      space.canUpdateStories();

      await apply();

      expect(space.writes).toEqual([]);
      expect(process.exitCode).toBe(2);
      const output = error.mock.calls.flat().join("\n");
      expect(output).toContain("Summer campaign (7)");
      expect(output).not.toContain("Spring campaign");
    });

    it("should run with --allow-pending-releases and list the releases it misses", async () => {
      const warn = vi.spyOn(getUI(), "warn");
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasStories(storyWithCard());
      space.hasReleases({ id: 7, name: "Summer campaign", released: false });
      space.canUpdateStories();

      await apply("--allow-pending-releases");

      expect(space.writes).toHaveLength(1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("Summer campaign (7)"));
    });

    it("should refuse to run when the releases can't be checked", async () => {
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasStories(storyWithCard());
      space.failsToListReleases();
      space.canUpdateStories();

      await apply();

      expect(space.writes).toEqual([]);
      expect(process.exitCode).toBe(1);
    });

    it("should warn and run with --allow-pending-releases when the releases can't be checked", async () => {
      const warn = vi.spyOn(getUI(), "warn");
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasStories(storyWithCard());
      space.failsToListReleases();
      space.canUpdateStories();

      await apply("--allow-pending-releases");

      expect(space.writes).toHaveLength(1);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("Could not check for pending releases"),
      );
    });

    it("should only warn on a dry run", async () => {
      const warn = vi.spyOn(getUI(), "warn");
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasStories(storyWithCard());
      space.hasReleases({ id: 7, name: "Summer campaign", released: false });

      await apply("--dry-run");

      expect(process.exitCode).toBeUndefined();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("Summer campaign (7)"));
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("Pass --releases to migrate its content too."),
      );
    });
  });

  describe("publishing", () => {
    const publishedStory = (id: number, unpublishedChanges: boolean) =>
      storyWithCard({
        id,
        slug: `story-${id}`,
        full_slug: `story-${id}`,
        published: true,
        unpublished_changes: unpublishedChanges,
      });

    it("should write drafts only and warn how many published stories that affects", async () => {
      const warn = vi.spyOn(getUI(), "warn");
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasStories(publishedStory(1, false), publishedStory(2, true), storyWithCard({ id: 3 }));
      space.canUpdateStories();

      await apply();

      expect(space.writes.some((write) => write.publish)).toBe(false);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("2 published stories were"));
    });

    it("should publish only the stories the --publish mode selects", async () => {
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasStories(publishedStory(1, false), publishedStory(2, true), storyWithCard({ id: 3 }));
      space.canUpdateStories();

      const warn = vi.spyOn(getUI(), "warn");

      await apply("--publish", "published");

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("--publish published doesn't select it"),
      );
      expect(space.writes.map(({ id, publish }) => ({ id, publish }))).toEqual([
        { id: 1, publish: true },
        { id: 2, publish: false },
        { id: 3, publish: false },
      ]);
    });

    it("should record a story it migrated as a draft but could not publish, so undo can restore it", async () => {
      const warn = vi.spyOn(getUI(), "warn");
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasStories(publishedStory(1, false));
      space.failsToPublishStories("The field card.heading can't be blank");

      await apply("--publish", "published");

      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/story-1.*: the draft was migrated, but publishing it failed: /),
      );
      expect(journalEntries()).toEqual([expect.objectContaining({ stories: 1 })]);
      expect(process.exitCode).toBe(2);
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining(
          "1 story was migrated as a draft but could not be published: story-1",
        ),
      );
    });

    it("should record a story several migrations changed but could not publish once, in every run", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      space.hasMigrations(
        ["0001-rename-card-title", renameCardTitle],
        ["0002-rename-card-to-teaser", renameCardToTeaser],
      );
      space.hasStories(publishedStory(1, false));
      space.failsToPublishStories("The field card.heading can't be blank");

      await apply("--publish", "published");

      expect(journalEntries()).toMatchObject([{ stories: 1 }, { stories: 1 }]);
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining(
          "1 story was migrated as a draft but could not be published: story-1",
        ),
      );
    });

    it("should reject an unknown --publish mode", async () => {
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasStories(storyWithCard());

      await apply("--publish", "everything");

      expect(space.writes).toEqual([]);
      expect(process.exitCode).toBe(2);
    });
  });
});

describe("migrations run command with migration functions and content migrations", () => {
  let space: ReturnType<typeof createRemoteSpace>;

  beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
  afterEach(() => {
    server.resetHandlers();
    vi.restoreAllMocks();
  });
  afterAll(() => server.close());

  beforeEach(() => {
    schemaModule = {};
    snapshotModules = {};
    space = createRemoteSpace(server);
    space.hasReleases();
    space.canUpdateStories();
  });

  const cardOf = (id: number) => (space.story(id)?.content.body as unknown[] | undefined)?.[0];

  it("should apply migration functions and content migrations from the same directory", async () => {
    space.hasMigrationFunction("card.js", (block) => ({ ...block, migrated: true }));
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithCard());

    await apply();

    expect(cardOf(1)).toEqual({
      _uid: "card-1",
      component: "card",
      headline: "Hi",
      migrated: true,
    });
  });

  it("should run no migration function when the space's blocks can't be listed for the content migrations", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    space.hasMigrationFunction("card.js", (block) => ({ ...block, migrated: true }));
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithCard());
    server.use(
      http.get(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components`, () =>
        HttpResponse.json({ error: "Internal Server Error" }, { status: 500 }),
      ),
    );

    await apply();

    expect(space.writes).toEqual([]);
  });

  it("should tell a .js content migration from a migration function by its default export", async () => {
    space.hasJsContentMigration("0001-rename-card-title", renameCardTitle);
    space.hasStories(storyWithCard());

    await apply();

    expect(cardOf(1)).toEqual({ _uid: "card-1", component: "card", headline: "Hi" });
    expect(journalEntries()).toEqual([
      expect.objectContaining({ migration: "0001-rename-card-title" }),
    ]);
  });

  it("should run a .js migration function whose name looks like a content migration", async () => {
    space.hasMigrationFunction("0001-card.js", (block) => ({ ...block, migrated: true }));
    space.hasStories(
      storyWithCard({
        content: {
          _uid: "root",
          component: "page",
          body: [{ _uid: "card-1", component: "0001-card", title: "Hi" }],
        },
      }),
    );

    await apply();

    expect(cardOf(1)).toEqual({
      _uid: "card-1",
      component: "0001-card",
      title: "Hi",
      migrated: true,
    });
    expect(journalEntries()).toEqual([]);
  });

  it("should list only content migrations, not a .js migration function with a numeric prefix, for an unknown name", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    space.hasMigrationFunction("3-article.js", (block) => ({ ...block, migrated: true }));
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithCard());

    await apply("0002-other");

    expect(process.exitCode).toBe(2);
    expect(error.mock.calls.flat().join("\n")).toContain(
      "Available content migrations: 0001-rename-card-title.",
    );
  });

  it("should select the migration functions of a component and the content migration with that id by name", async () => {
    space.hasMigrationFunction("card.js", (block) => ({ ...block, migrated: true }));
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithCard());

    await apply("0001-rename-card-title");

    expect(cardOf(1)).toEqual({ _uid: "card-1", component: "card", headline: "Hi" });
  });

  it("should select content migrations by id with --filter", async () => {
    space.hasMigrations(
      ["0001-rename-card-title", renameCardTitle],
      ["0002-rename-card-to-teaser", renameCardToTeaser],
    );
    space.hasStories(storyWithCard());

    await apply("--filter", "*-teaser");

    expect(cardOf(1)).toEqual({ _uid: "card-1", component: "teaser", title: "Hi" });
  });

  it("should migrate only the stories --starts-with selects with a content migration", async () => {
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(
      storyWithCard(),
      storyWithCard({ id: 2, slug: "post", full_slug: "blog/post" }),
    );

    await apply("--starts-with", "blog/");

    expect(space.writes.map((write) => write.id)).toEqual([2]);
  });

  it("should read content migrations from the --from space and record the run for --space", async () => {
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    vol.mkdirSync(".storyblok/migrations/67890", { recursive: true });
    vol.renameSync(
      `${MIGRATIONS_DIRECTORY}/0001-rename-card-title.ts`,
      ".storyblok/migrations/67890/0001-rename-card-title.ts",
    );
    space.hasStories(storyWithCard());

    await apply("--from", "67890");

    expect(cardOf(1)).toEqual({ _uid: "card-1", component: "card", headline: "Hi" });
    expect(journalEntries()).toEqual([expect.objectContaining({ space: DEFAULT_SPACE })]);
  });

  it("should refuse to run migration functions while a release is pending", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    space.hasMigrationFunction("card.js", (block) => ({ ...block, migrated: true }));
    space.hasStories(storyWithCard());
    space.hasReleases({ id: 7, name: "Summer campaign", released: false });

    await apply();

    expect(space.writes).toEqual([]);
    expect(process.exitCode).toBe(2);
  });
});

describe("migrations run command with migration functions and --releases", () => {
  let space: ReturnType<typeof createRemoteSpace>;
  const summer = { id: 7, name: "Summer campaign", released: false };
  const pageWith = (...body: unknown[]) => ({ _uid: "root", component: "page", body });
  const releaseCard = { _uid: "card-1", component: "card", title: "Summer" };

  beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
  afterEach(() => {
    server.resetHandlers();
    vi.restoreAllMocks();
  });
  afterAll(() => server.close());

  beforeEach(() => {
    schemaModule = {};
    snapshotModules = {};
    space = createRemoteSpace(server);
    space.canUpdateStories();
    space.hasMigrationFunction("card.js", (block) => ({ ...block, migrated: true }));
    space.hasStories(
      storyWithCard({ published: true }),
      storyWithCard({ id: 2, slug: "about", full_slug: "about", content: pageWith() }),
    );
    space.hasReleases(summer);
    space.hasReleaseVersion(7, 1, pageWith(releaseCard));
    space.hasReleaseVersion(7, 2, pageWith());
  });

  const rollbackFile = () =>
    Object.keys(vol.toJSON())
      .find((file) => file.endsWith(".jsonl"))
      ?.split("/")
      .pop();

  it("should apply the migration functions to the release's version of the stories, never publishing it", async () => {
    await apply("--releases", "all", "--publish", "all");

    expect(space.writes).toEqual([
      { id: 1, release: 7, content: pageWith({ ...releaseCard, migrated: true }), publish: false },
      {
        id: 1,
        content: pageWith({ _uid: "card-1", component: "card", title: "Hi", migrated: true }),
        publish: true,
      },
    ]);
    expect(process.exitCode).toBe(0);
  });

  it("should summarize each release on its own", async () => {
    const info = vi.spyOn(getUI(), "info");

    await apply("--releases", "all", "--dry-run");

    expect(space.writes).toEqual([]);
    expect(info).toHaveBeenCalledWith(
      'Release "Summer campaign" (7): Migration Results: 1 story would be migrated, 1 story skipped (No matching components found for card.js: 1).',
    );
  });

  it("should record the release's version in the rollback file, so a rollback restores it", async () => {
    await apply("--releases", "all");
    const file = rollbackFile();
    space.writes.length = 0;

    await migrationsCommand.parseAsync([
      "node",
      "test",
      "rollback",
      String(file),
      "--space",
      DEFAULT_SPACE,
    ]);

    expect(space.writes).toEqual([
      { id: 1, release: 7, content: pageWith(releaseCard), publish: false },
      {
        id: 1,
        content: pageWith({ _uid: "card-1", component: "card", title: "Hi" }),
        publish: true,
      },
    ]);
    expect(space.releaseContent(7, 1)).toEqual(pageWith(releaseCard));
    expect(process.exitCode).not.toBe(2);
  });

  it("should name each release before migrating its content", async () => {
    const info = vi.spyOn(getUI(), "info");

    await apply("--releases", "all");

    expect(info).toHaveBeenCalledWith('Migrating the content of release "Summer campaign" (7):');
  });

  it("should name the release of a story version the migration function failed on", async () => {
    const list = vi.spyOn(getUI(), "list");
    space.hasMigrationFunction("card.js", (block) => {
      if (block.title === "Summer") throw new Error("no summer");
      return { ...block, migrated: true };
    });

    await apply("--releases", "all");

    expect(list.mock.calls.flat(2).join("\n")).toContain(
      'Home (id 1) in release "Summer campaign" (7)',
    );
  });

  const rollBack = (...args: string[]) =>
    migrationsCommand.parseAsync([
      "node",
      "test",
      "rollback",
      String(rollbackFile()),
      ...args,
      "--space",
      DEFAULT_SPACE,
    ]);

  it("should roll a deployed release's stories back to the content the release held before the run", async () => {
    await apply("--releases", "all");
    space.writes.length = 0;
    space.deploysRelease(7);

    await rollBack();

    expect(space.writes).toEqual([{ id: 1, content: pageWith(releaseCard), publish: false }]);
    expect(process.exitCode).toBe(0);
  });

  it("should leave a story alone whose release version the run didn't change once the release is deployed", async () => {
    space.hasStories(storyWithCard({ id: 3, slug: "contact", full_slug: "contact" }));
    space.hasReleaseVersion(7, 3, pageWith());
    await apply("--releases", "all");
    space.writes.length = 0;
    space.deploysRelease(7);

    await rollBack();

    expect(space.writes.map((write) => write.id)).not.toContain(3);
    expect(space.story(3)?.content).toEqual(pageWith());
  });

  it("should leave the stories of a release whose state couldn't be checked as they are", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await apply("--releases", "all");
    space.writes.length = 0;
    space.deploysRelease(7);
    server.use(
      http.get(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/releases/:id`, () =>
        HttpResponse.json({ error: "Unavailable" }, { status: 503 }),
      ),
    );

    await rollBack();

    expect(space.writes.map((write) => write.id)).not.toContain(1);
    expect(process.exitCode).toBe(2);
  });

  it("should restore the stories of a release deleted since the run, but not its versions of them", async () => {
    await apply("--releases", "all");
    space.writes.length = 0;
    space.deletesRelease(7);

    await rollBack();

    expect(space.writes.map((write) => write.release)).toEqual([undefined]);
    expect(space.releaseContent(7, 1)).toBeUndefined();
  });

  it("should not refuse because of a selected release the run changed nothing in", async () => {
    space.hasReleases(summer, { id: 8, name: "Spring campaign", released: false });
    space.hasReleaseVersion(8, 2, pageWith());
    await apply("--releases", "all");

    await rollBack();

    expect(process.exitCode).toBe(0);
  });

  it("should refuse while a covered release holds a story the run changed that it didn't hold at the run", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    space.hasStories(storyWithCard({ id: 3, slug: "contact", full_slug: "contact" }));
    await apply("--releases", "all");
    space.hasReleaseVersion(7, 3, space.story(3)?.content ?? {});
    space.writes.length = 0;

    await rollBack();

    expect(space.writes).toEqual([]);
    expect(error.mock.calls.flat().join("\n")).toContain(
      'Release "Summer campaign" (7) now holds stories the run changed that it didn\'t hold at the run: contact.',
    );
  });

  it("should migrate the release's version of a story that --query matches only before the run", async () => {
    space.hasMigrationFunction("page.js", ({ kind, ...block }) => ({ ...block, category: kind }));
    space.hasStories(storyWithCard({ content: { ...pageWith(), kind: "MAIN" } }));
    space.hasReleaseVersion(7, 1, { ...pageWith(), kind: "LAUNCH" });

    await apply("--releases", "all", "--query", "[kind][is]=not_empty");

    expect(space.story(1)?.content).toEqual({ ...pageWith(), category: "MAIN" });
    expect(space.releaseContent(7, 1)).toEqual({ ...pageWith(), category: "LAUNCH" });
  });

  it("should migrate a story the release only unpublishes once, from its main content", async () => {
    space.hasMigrationFunction("card.js", (block) => ({ ...block, title: `${block.title}!` }));
    space.hasStories(storyWithCard({ id: 3, slug: "contact", full_slug: "contact" }));
    space.unpublishesInRelease(7, 3);

    await apply("--releases", "all");

    const migrated = pageWith({ _uid: "card-1", component: "card", title: "Hi!" });
    expect(space.story(3)?.content).toEqual(migrated);
    expect(space.releaseContent(7, 3)).toEqual(migrated);
  });

  it("should record the stories each release held when the run stopped while migrating the main content", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    server.use(
      http.get(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/stories`, ({ request }) =>
        new URL(request.url).searchParams.has("in_release")
          ? undefined
          : HttpResponse.json({ error: "Unauthorized" }, { status: 401 }),
      ),
    );

    await apply("--releases", "all");

    const lines = Object.entries(vol.toJSON())
      .find(([file]) => file.endsWith(".jsonl"))?.[1]
      ?.split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    expect(lines).toContainEqual({ releases: [{ id: 7, stories: [1, 2] }] });
  });

  it("should restore the stories of a release deleted since the run without publishing them, since it may have been deployed", async () => {
    const warn = vi.spyOn(getUI(), "warn");
    await apply("--releases", "all");
    space.writes.length = 0;
    space.deploysRelease(7);
    space.deletesRelease(7);

    await rollBack();

    expect(space.writes).toEqual([
      {
        id: 1,
        content: pageWith({ _uid: "card-1", component: "card", title: "Hi" }),
        publish: false,
      },
    ]);
    expect(warn).toHaveBeenCalledWith(
      "Release 7 may have been deployed before it was deleted, so the stories it held were rolled back as drafts and their published version was left as it is. Story ids: 1",
    );
  });

  it("should keep the story's current name when it restores a release's version of it", async () => {
    space.hasStories(
      storyWithCard({ id: 3, slug: "contact", full_slug: "contact", content: pageWith() }),
    );
    space.hasReleaseVersion(7, 3, pageWith(releaseCard));
    await apply("--releases", "all");
    space.renamesStory(3, "Contact us");

    await rollBack();

    expect(space.releaseContent(7, 3)).toEqual(pageWith(releaseCard));
    expect(space.story(3)?.name).toBe("Contact us");
  });

  const rollbackLines = () =>
    Object.entries(vol.toJSON())
      .find(([file]) => file.includes("/rollbacks/"))?.[1]
      ?.split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));

  it("should record the stories each release held before it writes the main content, so an interrupted run keeps them", async () => {
    space.hasReleaseVersion(7, 1, pageWith());
    let linesAtFirstMainWrite: unknown[] | undefined;
    space.canUpdateStories((_id, release) => {
      if (release === undefined) linesAtFirstMainWrite ??= rollbackLines() ?? [];
    });

    await apply("--releases", "all");

    expect(linesAtFirstMainWrite).toContainEqual({ releases: [{ id: 7, stories: [1, 2] }] });
  });

  it("should leave a story alone that a release deployed since replaced, when the run stopped while migrating the main content", async () => {
    space.hasStories(storyWithCard({ id: 3, slug: "contact", full_slug: "contact" }));
    space.hasReleaseVersion(7, 3, pageWith());
    let rollbackAtMainWrite: Record<string, string | null> = {};
    space.canUpdateStories((id, release) => {
      if (id !== 3 || release !== undefined) return;
      rollbackAtMainWrite = Object.fromEntries(
        Object.entries(vol.toJSON()).filter(([file]) => file.includes("/rollbacks/")),
      );
    });
    await apply("--releases", "all");
    vol.fromJSON(rollbackAtMainWrite);
    space.writes.length = 0;
    space.deploysRelease(7);

    await rollBack();

    expect(space.writes.map((write) => write.id)).not.toContain(3);
    expect(space.story(3)?.content).toEqual(pageWith());
  });

  it("should leave no rollback file when the run changed no story", async () => {
    space.hasStories(storyWithCard({ content: pageWith() }));
    space.hasReleaseVersion(7, 1, pageWith());

    await apply("--releases", "all");

    expect(Object.keys(vol.toJSON()).filter((file) => file.includes("/rollbacks/"))).toEqual([]);
  });

  it("should write release lines an older version of the CLI can't mistake for the main content", async () => {
    await apply("--releases", "all");

    const lines = Object.entries(vol.toJSON())
      .find(([file]) => file.endsWith(".jsonl"))?.[1]
      ?.split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));

    expect(lines).toContainEqual(expect.objectContaining({ storyId: 1 }));
    expect(lines?.filter((line) => line.storyId !== undefined)).toHaveLength(1);
  });
});
