import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { defineMigration, renameBlock, renameField, wrapChildren } from "@storyblok/schema";
import "../index";
import { migrationsCommand } from "../command";
import { DEFAULT_SPACE } from "../../__tests__/helpers";
import { getUI } from "../../../lib/ui";
import {
  createRemoteSpace,
  journalEntries,
  type RemoteStory,
  storyWithCard,
} from "../__tests__/content-migrations";

vi.mock("../../../utils/user-module", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/user-module")>()),
  importUserModuleDefault: vi.fn(),
}));

const server = setupServer();

const run = (command: string, ...args: string[]): Promise<unknown> =>
  migrationsCommand.parseAsync(["node", "test", command, ...args, "--space", DEFAULT_SPACE]);

const renameCardTitle = defineMigration([
  renameField({ block: "card", field: "title", to: "headline" }),
]);
const renameCardToTeaser = defineMigration([renameBlock({ block: "card", to: "teaser" })]);
const wrapPageBody = defineMigration([
  wrapChildren({ block: "page", field: "body", into: { block: "grid", field: "items" } }),
]);
const renameHeroSubtitle = defineMigration([
  renameField({ block: "hero", field: "subtitle", to: "tagline" }),
]);

const cardOf = (story: RemoteStory | undefined) =>
  (story?.content.body as Record<string, unknown>[] | undefined)?.[0];

describe("migrations rollback command for content migration runs", () => {
  let space: ReturnType<typeof createRemoteSpace>;

  beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
  afterEach(() => {
    server.resetHandlers();
    vi.restoreAllMocks();
  });
  afterAll(() => server.close());

  beforeEach(() => {
    space = createRemoteSpace(server);
    space.hasReleases();
    space.canUpdateStories();
  });

  it("should restore the content the most recent run changed and name the run first", async () => {
    const info = vi.spyOn(getUI(), "info");
    space.hasMigrations(
      ["0001-rename-card-title", renameCardTitle],
      ["0002-rename-card-to-teaser", renameCardToTeaser],
    );
    space.hasStories(storyWithCard());
    await run("run");
    info.mockClear();

    await run("rollback");

    expect(cardOf(space.story(1))).toEqual({ _uid: "card-1", component: "card", headline: "Hi" });
    expect(info.mock.calls[0]?.[0]).toMatch(
      /^Rolling back the most recent run .*0002-rename-card-to-teaser/,
    );
  });

  it("should read each story of the run once, several at a time within a bound", async () => {
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(
      ...Array.from({ length: 30 }, (_, index) =>
        storyWithCard({ id: index + 1, slug: `story-${index}`, full_slug: `story-${index}` }),
      ),
    );
    await run("run");
    space.forgetReads();
    space.delaysReads(5);

    await run("rollback");

    expect(cardOf(space.story(30))).toEqual({ _uid: "card-1", component: "card", title: "Hi" });
    expect([...space.reads].sort((a, b) => a - b)).toEqual(
      Array.from({ length: 30 }, (_, index) => index + 1),
    );
    expect(space.maxConcurrentReads()).toBeGreaterThan(1);
    expect(space.maxConcurrentReads()).toBeLessThan(30);
  });

  it("should roll back the named run while a later run changed other blocks", async () => {
    const story = storyWithCard();
    story.content.body = [
      { _uid: "card-1", component: "card", title: "Hi" },
      { _uid: "hero-1", component: "hero", subtitle: "Welcome" },
    ];
    space.hasMigrations(
      ["0001-rename-card-title", renameCardTitle],
      ["0002-rename-hero-subtitle", renameHeroSubtitle],
    );
    space.hasStories(story);
    await run("run");
    const [first] = journalEntries();

    await run("rollback", String(first.id));

    expect(space.story(1)?.content.body).toEqual([
      { _uid: "card-1", component: "card", title: "Hi" },
      { _uid: "hero-1", component: "hero", tagline: "Welcome" },
    ]);
  });

  it("should refuse to roll back a run while a later run that changed the same blocks is applied", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    space.hasMigrations(
      ["0001-rename-card-title", renameCardTitle],
      ["0002-rename-card-to-teaser", renameCardToTeaser],
    );
    space.hasStories(storyWithCard());
    await run("run");
    const [first, second] = journalEntries();
    space.writes.length = 0;

    await run("rollback", String(first.id));

    expect(space.writes).toEqual([]);
    expect(process.exitCode).toBe(2);
    expect(error.mock.calls.flat().join("\n")).toContain(
      `Roll them back first, newest first:\n  - ${second.id}`,
    );
  });

  it("should roll back an earlier run once the later run that changed the same blocks is rolled back", async () => {
    space.hasMigrations(
      ["0001-rename-card-title", renameCardTitle],
      ["0002-rename-card-to-teaser", renameCardToTeaser],
    );
    space.hasStories(storyWithCard());
    await run("run");
    const [first, second] = journalEntries();

    await run("rollback", String(second.id));
    await run("rollback", String(first.id));

    expect(cardOf(space.story(1))).toEqual({ _uid: "card-1", component: "card", title: "Hi" });
  });

  it("should fail for a run that is not recorded", async () => {
    await run("rollback", "2026-01-01T00-00-00-000Z-0001-unknown");

    expect(space.writes).toEqual([]);
    expect(process.exitCode).toBe(2);
  });

  it("should fail when no run is recorded for the space", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    await run("rollback");

    expect(process.exitCode).toBe(2);
    expect(error.mock.calls.flat().join("\n")).toContain(
      "No content migration runs or rollback files recorded for space",
    );
  });

  it("should leave a block edited since the run as it is", async () => {
    const warn = vi.spyOn(getUI(), "warn");
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithCard());
    await run("run");
    space.editsStory(1, (content) => {
      (content.body as Record<string, unknown>[])[0].headline = "Edited";
    });
    space.writes.length = 0;

    await run("rollback");

    expect(space.writes).toEqual([]);
    expect(cardOf(space.story(1))).toEqual({
      _uid: "card-1",
      component: "card",
      headline: "Edited",
    });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(
        "1 block was changed since the run and is left as it is: card card-1 (headline). Pass --force to overwrite.",
      ),
    );
  });

  it("should overwrite a block edited since the run with --force, after saying so", async () => {
    const warn = vi.spyOn(getUI(), "warn");
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithCard());
    await run("run");
    space.editsStory(1, (content) => {
      (content.body as Record<string, unknown>[])[0].headline = "Edited";
    });
    space.writes.length = 0;

    await run("rollback", "--force");

    expect(cardOf(space.story(1))).toEqual({ _uid: "card-1", component: "card", title: "Hi" });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(
        "1 block was changed since the run and will be overwritten: card card-1 (headline)",
      ),
    );
  });

  it("should keep the run open with --force when a block it would restore now sits elsewhere in the story", async () => {
    const warn = vi.spyOn(getUI(), "warn");
    const info = vi.spyOn(getUI(), "info");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    space.hasBlocks({ page: ["body"], grid: { items: "bloks" }, card: ["title"] });
    space.hasMigrations(["0001-wrap-page-body", wrapPageBody]);
    space.hasStories(storyWithCard());
    await run("run");
    space.editsStory(1, (content) => {
      const [grid] = content.body as { items: unknown[] }[];
      content.body = [grid, ...grid.items.splice(0)];
    });
    space.writes.length = 0;

    await run("rollback", "--force");

    expect(space.writes).toEqual([]);
    expect(process.exitCode).toBe(2);
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("will be overwritten"));
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(
        "1 block could not be restored, because a block it held now sits elsewhere in the story: page root (body)",
      ),
    );
    expect(info).toHaveBeenCalledWith(
      expect.stringMatching(
        /^Rolled back 0 stories of run .*; 1 story not rolled back, because a block now sits elsewhere in it\.$/,
      ),
    );
    expect(error.mock.calls.flat().join("\n")).toContain("The run is only partly rolled back");
    expect(journalEntries()).toEqual([
      expect.not.objectContaining({ undoneAt: expect.anything() }),
    ]);
  });

  it("should tell restored stories apart from stories left as changed or with nothing left to undo", async () => {
    const info = vi.spyOn(getUI(), "info");
    const twoCards = storyWithCard({ id: 2, slug: "about", full_slug: "about" });
    twoCards.content.body = [
      { _uid: "card-2", component: "card", title: "Hi" },
      { _uid: "card-3", component: "card", title: "Hi" },
    ];
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(
      storyWithCard(),
      twoCards,
      storyWithCard({ id: 3, slug: "contact", full_slug: "contact" }),
    );
    await run("run");
    const editHeadline = (content: Record<string, unknown>) => {
      (content.body as Record<string, unknown>[])[0].headline = "Edited";
    };
    space.editsStory(1, editHeadline);
    space.editsStory(2, editHeadline);

    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    process.exitCode = undefined;
    await run("rollback");

    expect(info).toHaveBeenCalledWith(
      expect.stringMatching(
        /^Rolled back 2 stories \(1 partly\) of run .*; 1 story left as changed since the run\.$/,
      ),
    );
    expect(process.exitCode).toBe(2);
    expect(error.mock.calls.flat().join("\n")).toContain("The run is only partly rolled back");
    process.exitCode = undefined;

    await run("rollback", "--force");

    expect(info).toHaveBeenLastCalledWith(
      expect.stringMatching(
        /^Rolled back 2 stories of run .*; 1 story had nothing left to roll back\.$/,
      ),
    );
  });

  it("should roll back the earlier run on a second rollback and list the runs as rolled back", async () => {
    const info = vi.spyOn(getUI(), "info");
    space.hasMigrations(
      ["0001-rename-card-title", renameCardTitle],
      ["0002-rename-card-to-teaser", renameCardToTeaser],
    );
    space.hasStories(storyWithCard());
    await run("run");

    await run("rollback");
    await run("rollback");

    expect(cardOf(space.story(1))).toEqual({ _uid: "card-1", component: "card", title: "Hi" });
    info.mockClear();
    await run("list");
    expect(info.mock.calls.map(([message]) => message)).toEqual([
      expect.stringMatching(/0001-rename-card-title .*\(rolled back /),
      expect.stringMatching(/0002-rename-card-to-teaser .*\(rolled back /),
      "Pending on this machine: 0001-rename-card-title, 0002-rename-card-to-teaser",
    ]);

    await run("rollback");
    expect(process.exitCode).toBe(2);
  });

  it("should keep when a run was first rolled back when it is rolled back again", async () => {
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithCard());
    await run("run");
    await run("rollback");
    const [undone] = journalEntries();
    vi.useFakeTimers({ now: Date.now() + 60_000, toFake: ["Date"] });

    try {
      await run("rollback", String(undone.id));
    } finally {
      vi.useRealTimers();
    }

    expect(journalEntries()).toEqual([expect.objectContaining({ undoneAt: undone.undoneAt })]);
  });

  it("should keep a run with blocks left in place open, so undo --force reaches them", async () => {
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithCard());
    await run("run");
    space.editsStory(1, (content) => {
      (content.body as Record<string, unknown>[])[0].headline = "Edited";
    });

    await run("rollback");
    await run("rollback", "--force");

    expect(cardOf(space.story(1))).toEqual({ _uid: "card-1", component: "card", title: "Hi" });
  });

  it("should list a run as partly rolled back while blocks are left in place, and as rolled back once they are restored", async () => {
    const info = vi.spyOn(getUI(), "info");
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithCard(), storyWithCard({ id: 2, slug: "about", full_slug: "about" }));
    await run("run");
    space.editsStory(1, (content) => {
      (content.body as Record<string, unknown>[])[0].headline = "Edited";
    });

    await run("rollback");
    info.mockClear();
    await run("list");

    expect(info.mock.calls.map(([line]) => line)).toEqual([
      expect.stringMatching(/\(partly rolled back [^)]+\)$/),
      "Pending on this machine: 0001-rename-card-title",
    ]);

    await run("rollback", "--force");
    info.mockClear();
    await run("list");

    expect(info).toHaveBeenCalledWith(expect.stringMatching(/ {2}\(rolled back [^)]+\)$/));
  });

  it("should fail, count the story as failed, and keep the run open when a write fails", async () => {
    const info = vi.spyOn(getUI(), "info");
    const warn = vi.spyOn(getUI(), "warn");
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithCard());
    await run("run", "--publish", "all");
    space.failsToUpdateStories();

    await run("rollback");

    expect(process.exitCode).toBe(2);
    expect(info).toHaveBeenCalledWith(
      expect.stringMatching(/Rolled back 0 stories .*; 1 story failed\.$/),
    );
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("for the first time"));
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^.*home.* could not be written: /));
    expect(journalEntries()).toEqual([
      expect.not.objectContaining({ undoneAt: expect.anything() }),
    ]);
  });

  it.each([
    ["deleted", (space: ReturnType<typeof createRemoteSpace>) => space.deletesStory(2), "2"],
    [
      "moved to the trash",
      (space: ReturnType<typeof createRemoteSpace>) => space.trashesStory(2),
      "about",
    ],
  ])("should undo the other stories when one was %s since the run", async (_, remove, named) => {
    const warn = vi.spyOn(getUI(), "warn");
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithCard(), storyWithCard({ id: 2, slug: "about", full_slug: "about" }));
    await run("run");
    remove(space);

    await run("rollback");

    expect(cardOf(space.story(1))).toEqual({ _uid: "card-1", component: "card", title: "Hi" });
    expect(warn).toHaveBeenCalledWith(
      `1 story was deleted since the run, so there is nothing to roll back there: ${named}`,
    );
    expect(process.exitCode).toBeUndefined();
  });

  it("should refuse while a release is pending unless --allow-pending-releases is passed", async () => {
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithCard());
    await run("run");
    space.hasReleases({ id: 7, name: "Summer campaign", released: false });
    space.writes.length = 0;

    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await run("rollback");

    expect(space.writes).toEqual([]);
    expect(process.exitCode).toBe(2);
    expect(error.mock.calls.flat().join("\n")).toContain(
      "This rollback doesn't restore release content, and deploying the release overwrites the stories it restores",
    );

    process.exitCode = undefined;
    await run("rollback", "--allow-pending-releases");

    expect(cardOf(space.story(1))).toEqual({ _uid: "card-1", component: "card", title: "Hi" });
  });

  describe("a run with --releases", () => {
    const summer = { id: 7, name: "Summer campaign", released: false };
    const releaseCard = { _uid: "card-1", component: "card", title: "Summer" };
    const pageWith = (...body: unknown[]) => ({ _uid: "root", component: "page", body });

    beforeEach(async () => {
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasStories(storyWithCard());
      space.hasReleases(summer);
      space.hasReleaseVersion(7, 1, pageWith(releaseCard));
      await run("run", "--releases", "all");
      space.writes.length = 0;
    });

    it("should restore the release's version of the stories too, without --allow-pending-releases", async () => {
      await run("rollback");

      expect(process.exitCode).toBeUndefined();
      expect(cardOf(space.story(1))).toEqual({ _uid: "card-1", component: "card", title: "Hi" });
      expect(space.releaseContent(7, 1)).toEqual(pageWith(releaseCard));
      expect(space.writes.find((write) => write.release === 7)?.publish).toBe(false);
    });

    it("should refuse while a release the run didn't cover is pending", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      space.hasReleases(summer, { id: 8, name: "Spring campaign", released: false });

      await run("rollback");

      expect(space.writes).toEqual([]);
      expect(process.exitCode).toBe(2);
      const output = error.mock.calls.flat().join("\n");
      expect(output).toContain("Spring campaign (8)");
      expect(output).not.toContain("Summer campaign (7)");
    });

    it("should roll back a deployed release's stories to the content the release held before the run", async () => {
      const warn = vi.spyOn(getUI(), "warn");
      space.deploysRelease(7);

      await run("rollback");

      expect(process.exitCode).toBeUndefined();
      expect(space.story(1)?.content).toEqual(pageWith(releaseCard));
      expect(space.writes).toEqual([{ id: 1, content: pageWith(releaseCard), publish: false }]);
      expect(warn).toHaveBeenCalledWith(
        'Release "Summer campaign" (7) was deployed since the run and replaced the content of the stories it held, so their content is rolled back to what the release held before the run. Their published version keeps the deployed content until they are published.',
      );
    });

    it("should leave a release deleted since the run alone and say so", async () => {
      const warn = vi.spyOn(getUI(), "warn");
      space.deletesRelease(7);

      await run("rollback");

      expect(cardOf(space.story(1))).toEqual({ _uid: "card-1", component: "card", title: "Hi" });
      expect(space.writes.filter((write) => write.release !== undefined)).toEqual([]);
      expect(warn).toHaveBeenCalledWith(
        "Release 7 no longer exists, so the run's changes to its content were not rolled back. Story ids: 1",
      );
    });

    it("should not add a story back to a release it was removed from since the run", async () => {
      const warn = vi.spyOn(getUI(), "warn");
      space.removesFromRelease(7, 1);

      await run("rollback");

      expect(space.releaseContent(7, 1)).toBeUndefined();
      expect(cardOf(space.story(1))).toEqual({ _uid: "card-1", component: "card", title: "Hi" });
      expect(warn).toHaveBeenCalledWith(
        'Release "Summer campaign" (7) no longer holds 1 story the run changed in it, so there is nothing to roll back there: home',
      );
    });
  });

  describe("a run with --releases, once the release changed", () => {
    const summer = { id: 7, name: "Summer campaign", released: false };
    const releaseCard = { _uid: "card-1", component: "card", title: "Summer" };
    const pageWith = (...body: unknown[]) => ({ _uid: "root", component: "page", body });

    beforeEach(() => {
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasReleases(summer);
    });

    it("should leave a story alone whose release version the run didn't change once the release is deployed", async () => {
      space.hasStories(
        storyWithCard(),
        storyWithCard({ id: 2, slug: "about", full_slug: "about" }),
      );
      space.hasReleaseVersion(7, 1, pageWith(releaseCard));
      space.hasReleaseVersion(7, 2, pageWith());
      await run("run", "--releases", "all");
      space.deploysRelease(7);
      space.writes.length = 0;

      await run("rollback");

      expect(space.story(1)?.content).toEqual(pageWith(releaseCard));
      expect(space.story(2)?.content).toEqual(pageWith());
      expect(space.writes.map((write) => write.id)).toEqual([1]);
      expect(process.exitCode).toBeUndefined();
    });

    it("should roll back a block only the release version held once the release is deployed", async () => {
      space.hasStories(storyWithCard({ content: pageWith() }));
      space.hasReleaseVersion(7, 1, pageWith(releaseCard));
      await run("run", "--releases", "all");
      space.deploysRelease(7);

      await run("rollback");

      expect(space.story(1)?.content).toEqual(pageWith(releaseCard));
      expect(journalEntries().at(-1)).toHaveProperty("undoneAt");
    });

    it("should leave the stories of a release whose state couldn't be checked as they are, and keep the run open", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      space.hasStories(storyWithCard());
      space.hasReleaseVersion(7, 1, storyWithCard().content);
      await run("run", "--releases", "all");
      space.deploysRelease(7);
      space.writes.length = 0;
      server.use(
        http.get(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/releases/:id`, () =>
          HttpResponse.json({ error: "Unavailable" }, { status: 503 }),
        ),
      );

      await run("rollback");

      expect(space.writes).toEqual([]);
      expect(process.exitCode).toBe(2);
      expect(journalEntries().at(-1)).not.toHaveProperty("undoneAt");
    });

    it("should restore a pending release's version of a story that two deployed releases held", async () => {
      space.hasReleases(
        summer,
        { id: 8, name: "Spring campaign", released: false },
        { id: 9, name: "Autumn campaign", released: false },
      );
      space.hasStories(storyWithCard());
      for (const release of [7, 8, 9]) space.hasReleaseVersion(release, 1, pageWith(releaseCard));
      await run("run", "--releases", "all");
      space.deploysRelease(7);
      space.deploysRelease(8);

      await run("rollback");

      expect(space.releaseContent(9, 1)).toEqual(pageWith(releaseCard));
    });

    it("should refuse while a later run changed a block the run changed in a release deployed since", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      space.hasStories(storyWithCard({ content: pageWith() }));
      space.hasReleaseVersion(7, 1, pageWith(releaseCard));
      await run("run", "--releases", "all");
      space.deploysRelease(7);
      space.hasMigrations(["0002-rename-card-to-teaser", renameCardToTeaser]);
      await run("run");
      const [first, second] = journalEntries();
      space.writes.length = 0;

      await run("rollback", String(first.id));

      expect(space.writes).toEqual([]);
      expect(process.exitCode).toBe(2);
      expect(error.mock.calls.flat().join("\n")).toContain(
        `Roll them back first, newest first:\n  - ${second.id}`,
      );
    });

    it("should refuse while a covered release holds a story the run changed that it didn't hold at the run", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      space.hasStories(
        storyWithCard(),
        storyWithCard({ id: 2, slug: "about", full_slug: "about" }),
      );
      space.hasReleaseVersion(7, 1, pageWith(releaseCard));
      await run("run", "--releases", "all");
      space.hasReleaseVersion(7, 2, space.story(2)?.content ?? {});
      space.writes.length = 0;

      await run("rollback");

      expect(space.writes).toEqual([]);
      expect(process.exitCode).toBe(2);
      expect(error.mock.calls.flat().join("\n")).toContain(
        'Release "Summer campaign" (7) now holds stories the run changed that it didn\'t hold at the run: about.',
      );

      process.exitCode = undefined;
      await run("rollback", "--allow-pending-releases");

      expect(cardOf(space.story(2))).toEqual({ _uid: "card-1", component: "card", title: "Hi" });
    });
  });

  describe("content the space's schema doesn't define", () => {
    it("should warn before writing when the restored content uses a block the schema no longer defines", async () => {
      const warn = vi.spyOn(getUI(), "warn");
      const warningsAtFirstWrite: string[] = [];
      space.hasMigrations(["0001-rename-card-to-teaser", renameCardToTeaser]);
      space.hasStories(
        storyWithCard(),
        storyWithCard({ id: 2, slug: "about", full_slug: "about" }),
      );
      await run("run");
      space.hasBlocks({ page: ["body"], teaser: ["title"] });
      space.canUpdateStories(() => {
        if (warningsAtFirstWrite.length === 0) {
          warningsAtFirstWrite.push(...warn.mock.calls.map(([message]) => String(message)));
        }
      });

      await run("rollback");

      expect(cardOf(space.story(1))).toEqual({ _uid: "card-1", component: "card", title: "Hi" });
      expect(warningsAtFirstWrite).toContain(
        `The rollback restores content that uses blocks or fields the space's schema doesn't define:\n  - block "card": home, about\nRoll back the schema to its version from before the run with "storyblok schema rollback", or push that version, so the space defines them again.`,
      );
    });

    it("should warn when the restored content uses a field its block's schema no longer defines", async () => {
      const warn = vi.spyOn(getUI(), "warn");
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasStories(storyWithCard());
      await run("run");
      space.hasBlocks({ page: ["body"], card: ["headline"] });

      await run("rollback");

      expect(cardOf(space.story(1))).toEqual({ _uid: "card-1", component: "card", title: "Hi" });
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(`\n  - field "title" of block "card": home\n`),
      );
    });

    it("should not warn about blocks and fields the story held before the rollback", async () => {
      const warn = vi.spyOn(getUI(), "warn");
      const story = storyWithCard();
      story.content.body = [
        { _uid: "card-1", component: "card", title: "Hi" },
        { _uid: "legacy-1", component: "legacy", text: "Old" },
      ];
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasStories(story);
      await run("run");

      await run("rollback");

      expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("schema doesn't define"));
    });

    it("should roll back and warn when the space's schema can't be read", async () => {
      const warn = vi.spyOn(getUI(), "warn");
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasStories(storyWithCard());
      await run("run");
      server.use(
        http.get(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components`, () =>
          HttpResponse.json({ error: "Forbidden" }, { status: 403 }),
        ),
      );

      await run("rollback");

      expect(cardOf(space.story(1))).toEqual({ _uid: "card-1", component: "card", title: "Hi" });
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/^Could not check the restored content against the space's schema: /),
      );
    });
  });

  describe("publishing", () => {
    const publishedStory = () => storyWithCard({ published: true, unpublished_changes: false });

    it("should republish a story the run published", async () => {
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasStories(publishedStory());
      await run("run", "--publish", "published");
      space.writes.length = 0;

      await run("rollback");

      expect(space.writes).toMatchObject([{ id: 1, publish: true }]);
    });

    it("should restore only the draft of a story edited since the run published it", async () => {
      const warn = vi.spyOn(getUI(), "warn");
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasStories(publishedStory());
      await run("run", "--publish", "published");
      space.editsStory(1, (content) => {
        content.seo = "Edited";
      });
      space.writes.length = 0;

      await run("rollback");

      expect(space.writes).toMatchObject([{ id: 1, publish: false }]);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("only the draft was restored: home"),
      );
    });

    it("should keep the run open while a story still publishes migrated content, and say how to finish", async () => {
      const warn = vi.spyOn(getUI(), "warn");
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasStories(publishedStory());
      await run("run", "--publish", "published");
      const [recorded] = journalEntries();
      space.failsToPublishStories("The field card.headline can't be blank");
      const error = vi.spyOn(console, "error").mockImplementation(() => {});

      await run("rollback");

      expect(cardOf(space.story(1))).toEqual({ _uid: "card-1", component: "card", title: "Hi" });
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(
          /home.*: the draft was restored, but publishing it failed: .*can't be blank/,
        ),
      );
      expect(process.exitCode).toBe(2);
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining(
          `1 story still publishes the content the run published, because publishing the restored draft failed: home. Push the schema as it was before the run, then run "storyblok migrations rollback ${String(recorded.id)}" again to publish the restored draft.`,
        ),
      );
      const info = vi.spyOn(getUI(), "info");
      await run("list");
      expect(info.mock.calls.map(([line]) => line)).toEqual([
        expect.stringMatching(/\(partly rolled back [^)]+\)$/),
        "Pending on this machine: 0001-rename-card-title",
      ]);
    });

    it("should publish the restored draft on the next rollback once publishing succeeds, and mark the run rolled back", async () => {
      const info = vi.spyOn(getUI(), "info");
      vi.spyOn(console, "error").mockImplementation(() => {});
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasStories(publishedStory());
      await run("run", "--publish", "published");
      space.failsToPublishStories("The field card.headline can't be blank");
      await run("rollback");
      space.canUpdateStories();
      space.writes.length = 0;
      process.exitCode = undefined;

      await run("rollback");

      expect(space.writes).toEqual([
        {
          id: 1,
          content: expect.objectContaining({
            body: [{ _uid: "card-1", component: "card", title: "Hi" }],
          }),
          publish: true,
        },
      ]);
      expect(process.exitCode).toBeUndefined();
      expect(info).toHaveBeenLastCalledWith(
        expect.stringMatching(
          /^Rolled back 0 stories of run .*; published the restored draft of 1 story\.$/,
        ),
      );
      info.mockClear();
      await run("list");
      expect(info).toHaveBeenCalledWith(expect.stringMatching(/ {2}\(rolled back [^)]+\)$/));
    });

    it("should publish a restored draft whose publish failed on a retry after the rollback stopped partway", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasStories(
        publishedStory(),
        storyWithCard({ id: 2, slug: "about", full_slug: "about", published: true }),
      );
      await run("run", "--publish", "published");
      space.failsToPublishStories("The field card.headline can't be blank");
      let stopped!: () => void;
      const stoppedAtSecondWrite = new Promise<void>((resolve) => {
        stopped = resolve;
      });
      server.use(
        http.put(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/stories/2`, () => {
          stopped();
          // Never answers, as when the process dies while the write is in flight.
          return new Promise<never>(() => {});
        }),
      );
      void run("rollback");
      await stoppedAtSecondWrite;
      space.canUpdateStories();
      space.writes.length = 0;
      process.exitCode = undefined;

      await run("rollback");

      expect(space.writes.map(({ id, publish }) => ({ id, publish }))).toEqual([
        { id: 1, publish: true },
        { id: 2, publish: true },
      ]);
      expect(space.story(1)).toMatchObject({ published: true, unpublished_changes: false });
    });

    it("should not publish a restored draft an editor changed after a republish failed", async () => {
      const warn = vi.spyOn(getUI(), "warn");
      vi.spyOn(console, "error").mockImplementation(() => {});
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasStories(publishedStory());
      await run("run", "--publish", "published");
      space.failsToPublishStories("The field card.headline can't be blank");
      await run("rollback");
      space.canUpdateStories();
      space.editsStory(1, (content) => {
        content.seo = "Edited";
      });
      space.writes.length = 0;
      process.exitCode = undefined;

      await run("rollback");

      expect(space.writes).toEqual([]);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("only the draft was restored: home"),
      );
      expect(process.exitCode).toBeUndefined();
    });

    it("should roll back a story whose publish failed during the run as a draft only, without publish warnings", async () => {
      const warn = vi.spyOn(getUI(), "warn");
      vi.spyOn(console, "error").mockImplementation(() => {});
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasStories(
        storyWithCard(),
        storyWithCard({ id: 2, slug: "about", full_slug: "about", published: true }),
      );
      space.failsToPublishStories("The field card.headline can't be blank");
      await run("run", "--publish", "all");
      space.canUpdateStories();
      warn.mockClear();
      process.exitCode = undefined;

      await run("rollback");

      expect(space.writes.map(({ id, publish }) => ({ id, publish }))).toEqual([
        { id: 1, publish: false },
        { id: 2, publish: false },
      ]);
      expect(warn).not.toHaveBeenCalled();
      expect(process.exitCode).toBeUndefined();
    });

    it("should report a story the run published for the first time", async () => {
      const warn = vi.spyOn(getUI(), "warn");
      space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
      space.hasStories(storyWithCard());
      await run("run", "--publish", "all");
      space.writes.length = 0;

      await run("rollback");

      expect(space.writes).toMatchObject([{ id: 1, publish: false }]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("for the first time"));
    });
  });
});

describe("migrations rollback command with runs that changed nothing", () => {
  let space: ReturnType<typeof createRemoteSpace>;

  beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
  afterEach(() => {
    server.resetHandlers();
    vi.restoreAllMocks();
  });
  afterAll(() => server.close());

  beforeEach(() => {
    space = createRemoteSpace(server);
    space.hasReleases();
    space.canUpdateStories();
  });

  it("should roll back the latest run that changed stories, not a later run that changed nothing", async () => {
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithCard());
    await run("run");
    space.hasMigrations(["0002-rename-hero-subtitle", renameHeroSubtitle]);
    await run("run");

    await run("rollback");

    expect(cardOf(space.story(1))).toEqual({ _uid: "card-1", component: "card", title: "Hi" });
  });

  it("should say that no run has changes to roll back when the runs left changed nothing", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    space.hasMigrations(["0001-rename-hero-subtitle", renameHeroSubtitle]);
    space.hasStories(storyWithCard());
    await run("run");

    await run("rollback");

    const printed = error.mock.calls.flat().join("\n");
    expect(printed).toContain(
      `No content migration run recorded for space ${DEFAULT_SPACE} has changes left to roll back. The runs not rolled back changed no stories.`,
    );
    expect(printed).not.toContain("already rolled back");
  });

  it("should say a named run that changed nothing has nothing to roll back, and leave it in place", async () => {
    const info = vi.spyOn(getUI(), "info");
    space.hasMigrations(["0001-rename-hero-subtitle", renameHeroSubtitle]);
    space.hasStories(storyWithCard());
    await run("run");
    const [recorded] = journalEntries();
    info.mockClear();
    process.exitCode = undefined;

    await run("rollback", String(recorded.id));

    expect(info).toHaveBeenCalledWith(
      `Run ${String(recorded.id)} changed no stories, so there is nothing to roll back.`,
    );
    expect(info).not.toHaveBeenCalledWith(expect.stringContaining("Rolled back"));
    expect(process.exitCode).toBeUndefined();
    expect(journalEntries()).toEqual([
      expect.not.objectContaining({ undoneAt: expect.anything() }),
    ]);
  });

  it("should list a run that changed nothing as having nothing to roll back", async () => {
    const info = vi.spyOn(getUI(), "info");
    space.hasMigrations(["0001-rename-hero-subtitle", renameHeroSubtitle]);
    space.hasStories(storyWithCard());
    await run("run");
    info.mockClear();

    await run("list");

    expect(info.mock.calls.map(([line]) => line)).toEqual([
      expect.stringMatching(
        /0001-rename-hero-subtitle {2}0 stories, 0 blocks {2}\(nothing to roll back\)$/,
      ),
    ]);
  });
});

describe("migrations rollback command for rollback files", () => {
  let space: ReturnType<typeof createRemoteSpace>;

  beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
  afterEach(() => {
    server.resetHandlers();
    vi.restoreAllMocks();
  });
  afterAll(() => server.close());

  beforeEach(() => {
    space = createRemoteSpace(server);
    space.hasReleases();
    space.canUpdateStories();
  });

  const before = { _uid: "root", component: "page", body: [] };

  it("should restore the stories a rollback file names, with or without its extension", async () => {
    space.hasStories(storyWithCard());
    space.hasRollbackFile("card.1767225600000", { storyId: 1, name: "Home", content: before });

    await run("rollback", "card.1767225600000.jsonl");

    expect(space.story(1)?.content).toEqual(before);
  });

  it("should refuse to restore a rollback file while a release is pending", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    space.hasStories(storyWithCard());
    space.hasRollbackFile("card.1767225600000", { storyId: 1, name: "Home", content: before });
    space.hasReleases({ id: 7, name: "Summer campaign", released: false });

    await run("rollback", "card.1767225600000");

    expect(space.writes).toEqual([]);
  });

  it("should name neither a recorded run nor a rollback file it doesn't find", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    await run("rollback", "card.1767225600000");

    expect(process.exitCode).toBe(2);
    expect(error.mock.calls.flat().join("\n")).toContain(
      'No recorded run or rollback file "card.1767225600000"',
    );
  });

  it("should not pick a rollback file as the most recent run, and name the rollback files to pass instead", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    space.hasStories(storyWithCard());
    space.hasRollbackFile("card.1767225600000", { storyId: 1, name: "Home", content: before });
    space.hasRollbackFile("hero.1767312000000", { storyId: 1, name: "Home", content: before });

    await run("rollback");

    expect(space.writes).toEqual([]);
    expect(process.exitCode).toBe(2);
    const output = error.mock.calls.flat().join("\n");
    expect(output).toContain("pass its rollback file name");
    expect(output).toContain(
      "Rollback files, most recent first: hero.1767312000000, card.1767225600000.",
    );
  });

  it("should list rollback files beside recorded runs, oldest first", async () => {
    const info = vi.spyOn(getUI(), "info");
    space.hasMigrations(["0001-rename-card-title", renameCardTitle]);
    space.hasStories(storyWithCard());
    space.hasRollbackFile(
      "card.1767225600000",
      { storyId: 1, name: "Home", content: before },
      { storyId: 2, name: "About", content: before },
    );
    await run("run");
    info.mockClear();

    await run("list");

    expect(info.mock.calls.map(([line]) => line)).toEqual([
      "card.1767225600000  migration functions  2 stories  (rollback file)",
      expect.stringMatching(/-0001-rename-card-title {2}1 story, 1 block$/),
    ]);
  });
});
