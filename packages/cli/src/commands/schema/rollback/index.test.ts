import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { vol } from "memfs";
import { confirm, select } from "@inquirer/prompts";
import { basename, join, relative } from "pathe";

import "../index";
import { schemaCommand } from "../command";
import { CHANGESETS_DIR } from "../changeset";
import { DEFAULT_SPACE, getID } from "../../__tests__/helpers";
import { resolveCommandPath } from "../../../utils/filesystem";
import type { ChangesetData } from "../types";
import { delay } from "../../../utils/fetch";
import { RENAME_STALL_MS } from "../rename-block";
import { latestPushChanging } from "../../migrations/generate/actions";

vi.mock("../../../utils/fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/fetch")>()),
  delay: vi.fn(),
}));

vi.mock("@inquirer/prompts", () => ({
  confirm: vi.fn(),
  select: vi.fn(),
}));

vi.spyOn(console, "warn");
vi.spyOn(console, "error");

interface MockComponent {
  id: number;
  name: string;
  created_at: string;
  updated_at: string;
  schema: Record<string, Record<string, unknown>>;
}

function makeMockComponent(overrides: Partial<MockComponent> = {}): MockComponent {
  const id = getID();
  return {
    id,
    name: `component-${id}`,
    created_at: "2024-01-01",
    updated_at: "2024-01-01",
    schema: { title: { type: "text", pos: 0 } },
    ...overrides,
  };
}

function makeChangeset(
  changes: ChangesetData["changes"],
  overrides: Partial<ChangesetData> = {},
): ChangesetData {
  return {
    timestamp: "2026-04-10T12:00:00.000Z",
    spaceId: Number(DEFAULT_SPACE),
    remote: { components: [], componentFolders: [], datasources: [] },
    changes,
    ...overrides,
  };
}

const changesetPath = (name: string) => join(resolveCommandPath(CHANGESETS_DIR), `${name}.json`);
const CHANGESET_PATH = changesetPath("20260410120000");
const stripDriveLetter = (p: string) => p.replace(/^[a-z]:/i, "");
const OTHER_SPACE = 99999;

const server = setupServer();

const preconditions = {
  hasChangeset(changeset: ChangesetData) {
    this.hasChangesetFiles({ [CHANGESET_PATH]: changeset });
  },
  hasChangesetFiles(files: Record<string, ChangesetData | string>) {
    vol.fromJSON(
      Object.fromEntries(
        Object.entries(files).map(([path, content]) => [
          path,
          typeof content === "string" ? content : JSON.stringify(content),
        ]),
      ),
    );
  },
  hasRemoteComponents(components: MockComponent[]) {
    server.use(
      http.get(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components`, () =>
        HttpResponse.json({ components }),
      ),
    );
  },
  hasRemoteFolders(componentGroups: Record<string, unknown>[] = []) {
    server.use(
      http.get(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/component_groups`, () =>
        HttpResponse.json({ component_groups: componentGroups }),
      ),
    );
  },
  failsToDeleteComponents() {
    server.use(
      http.delete(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components/:id`, () =>
        HttpResponse.json({ message: "Internal Server Error" }, { status: 500 }),
      ),
    );
  },
  hasRemoteDatasources(datasources: unknown[] = []) {
    server.use(
      http.get(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/datasources`, () =>
        HttpResponse.json({ datasources }),
      ),
    );
  },
  hasRemoteTags() {
    server.use(
      http.get(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/internal_tags`, () =>
        HttpResponse.json({ internal_tags: [] }),
      ),
    );
  },
  hasEmptyRemote() {
    this.hasRemoteSchema([]);
  },
  hasRemoteSchema(components: MockComponent[]) {
    this.hasRemoteComponents(components);
    this.hasRemoteFolders();
    this.hasRemoteDatasources();
    this.hasRemoteTags();
  },
  canCreateComponents() {
    server.use(
      http.post(
        `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components`,
        async ({ request }) => {
          const body = (await request.json()) as { component: { name: string } };
          return HttpResponse.json({ component: { id: getID(), ...body.component } });
        },
      ),
    );
  },
  canDeleteComponents() {
    server.use(
      http.delete(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components/:id`, () =>
        HttpResponse.json({}),
      ),
    );
  },
  canUpdateComponents() {
    server.use(
      http.put(
        `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components/:id`,
        async ({ request }) => {
          const body = (await request.json()) as { component: MockComponent };
          return HttpResponse.json({ component: body.component });
        },
      ),
    );
  },
  /** Records component updates; the space keeps `stories` stories on a block it renames in them. */
  renamesBlocksInStories(
    usage: Record<string, number>,
    { stalls = false, renamedPerPoll }: { stalls?: boolean; renamedPerPoll?: number } = {},
  ) {
    const writes: { name: string; updateContent: boolean }[] = [];
    let pending: { from: string; to: string; write: (typeof writes)[number] } | undefined;
    server.use(
      http.put(
        `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components/:id`,
        async ({ request }) => {
          const { component } = (await request.json()) as { component: MockComponent };
          const updateContent = new URL(request.url).searchParams.get("update_content") === "true";
          writes.push({ name: component.name, updateContent });
          return HttpResponse.json({ component });
        },
      ),
      http.get(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/stories`, ({ request }) => {
        const block = new URL(request.url).searchParams.get("contain_component") ?? "";
        const last = writes.at(-1);
        if (last?.updateContent && pending?.write !== last) {
          pending = { from: block, to: last.name, write: last };
        }
        if (pending && !stalls) {
          const moved = Math.min(renamedPerPoll ?? Infinity, usage[pending.from] ?? 0);
          usage[pending.to] = (usage[pending.to] ?? 0) + moved;
          usage[pending.from] = (usage[pending.from] ?? 0) - moved;
        }
        return HttpResponse.json(
          { stories: [] },
          { headers: { Total: String(usage[block] ?? 0) } },
        );
      }),
    );
    return writes;
  },
  confirmsPrompt() {
    vi.mocked(confirm).mockResolvedValue(true);
  },
  cancelsPrompt() {
    vi.mocked(confirm).mockResolvedValue(false);
  },
};

describe("schema rollback command", () => {
  beforeAll(() => server.listen({ onUnhandledRequest: "error" }));

  afterEach(() => {
    vi.resetAllMocks();
    vi.clearAllMocks();
    vol.reset();
    server.resetHandlers();
  });

  afterAll(() => server.close());

  it("should show diff and stop in dry-run mode", async () => {
    const comp = makeMockComponent({ name: "hero" });
    preconditions.hasChangeset(
      makeChangeset([{ type: "component", name: "hero", action: "create", after: { ...comp } }]),
    );
    preconditions.hasRemoteSchema([comp]);

    await schemaCommand.parseAsync([
      "node",
      "test",
      "rollback",
      CHANGESET_PATH,
      "--space",
      DEFAULT_SPACE,
      "--dry-run",
    ]);

    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("Dry run"));
  });

  it("should refuse in dry-run mode a rollback the Management API would reject", async () => {
    preconditions.hasChangeset(
      makeChangeset([
        {
          type: "datasource",
          name: "Colors",
          action: "update",
          before: {
            name: "Colors",
            slug: "colors",
            dimensions: [
              { name: "A", entry_value: "a" },
              { name: "C", entry_value: "c" },
            ],
          },
          after: { name: "Colors", slug: "colors", dimensions: [{ name: "C", entry_value: "a" }] },
        },
      ]),
    );
    preconditions.hasRemoteComponents([]);
    preconditions.hasRemoteFolders();
    preconditions.hasRemoteTags();
    preconditions.hasRemoteDatasources([
      {
        id: 5,
        name: "Colors",
        slug: "colors",
        dimensions: [{ id: 10, name: "C", entry_value: "a" }],
      },
    ]);

    await schemaCommand.parseAsync([
      "node",
      "test",
      "rollback",
      CHANGESET_PATH,
      "--space",
      DEFAULT_SPACE,
      "--dry-run",
    ]);

    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("Datasource 'Colors' cannot be updated in one step"),
    );
    expect(console.error).not.toHaveBeenCalledWith(expect.stringContaining("Dry run"));
    expect(process.exitCode).toBe(2);
  });

  it("includes folder operations in the rollback preview", async () => {
    preconditions.hasChangeset(
      makeChangeset([
        {
          type: "folder",
          name: "layout",
          action: "create",
          after: { name: "Layout", path: "layout", parentPath: null },
        },
      ]),
    );
    preconditions.hasEmptyRemote();

    await schemaCommand.parseAsync([
      "node",
      "test",
      "rollback",
      CHANGESET_PATH,
      "--space",
      DEFAULT_SPACE,
      "--dry-run",
    ]);

    // The folder is surfaced under a Folders section (create inverts to delete),
    // not skipped with a "not rolled back" note.
    const logged = (console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls
      .flat()
      .join("\n");
    expect(logged).toContain("Folders");
    expect(logged).toContain("layout");
    expect(console.error).not.toHaveBeenCalledWith(expect.stringContaining("not rolled back"));
  });

  it("should cancel when user declines confirmation", async () => {
    const comp = makeMockComponent({ name: "hero" });
    preconditions.hasChangeset(
      makeChangeset([{ type: "component", name: "hero", action: "create", after: { ...comp } }]),
    );
    preconditions.cancelsPrompt();
    preconditions.hasRemoteSchema([comp]);

    await schemaCommand.parseAsync([
      "node",
      "test",
      "rollback",
      CHANGESET_PATH,
      "--space",
      DEFAULT_SPACE,
    ]);

    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("cancelled"));
  });

  it("should roll back a create by deleting the component", async () => {
    const comp = makeMockComponent({ name: "hero" });
    preconditions.hasChangeset(
      makeChangeset([{ type: "component", name: "hero", action: "create", after: { ...comp } }]),
    );
    preconditions.confirmsPrompt();
    preconditions.hasRemoteComponents([comp]);
    preconditions.hasRemoteFolders();
    preconditions.hasRemoteDatasources();
    preconditions.hasRemoteTags();
    preconditions.canDeleteComponents();

    await schemaCommand.parseAsync([
      "node",
      "test",
      "rollback",
      CHANGESET_PATH,
      "--space",
      DEFAULT_SPACE,
    ]);

    // A new rollback changeset should be saved
    const files = Object.keys(vol.toJSON());
    expect(files.some((f) => f.includes("schema/changesets/") && f !== CHANGESET_PATH)).toBe(true);
  });

  it("should roll back an update by restoring the before state", async () => {
    const comp = makeMockComponent({ name: "hero" });
    const before = { ...comp, display_name: "Old Hero" };
    const after = { ...comp, display_name: "New Hero" };
    preconditions.hasChangeset(
      makeChangeset([{ type: "component", name: "hero", action: "update", before, after }]),
    );
    preconditions.confirmsPrompt();
    preconditions.hasRemoteComponents([comp]);
    preconditions.hasRemoteFolders();
    preconditions.hasRemoteDatasources();
    preconditions.hasRemoteTags();
    preconditions.canUpdateComponents();

    await schemaCommand.parseAsync([
      "node",
      "test",
      "rollback",
      CHANGESET_PATH,
      "--space",
      DEFAULT_SPACE,
    ]);

    const files = Object.keys(vol.toJSON());
    expect(files.some((f) => f.includes("schema/changesets/") && f !== CHANGESET_PATH)).toBe(true);
  });

  it("should rename the block back in the stories that use it when rolling back a block rename", async () => {
    const landing = makeMockComponent({ name: "landing" });
    const before = { ...landing, name: "page" };
    preconditions.hasChangeset(
      makeChangeset([
        { type: "component", name: "landing", action: "update", before, after: { ...landing } },
      ]),
    );
    preconditions.hasRemoteComponents([landing]);
    preconditions.hasRemoteFolders();
    preconditions.hasRemoteDatasources();
    preconditions.hasRemoteTags();
    const usage: Record<string, number> = { landing: 138 };
    const writes = preconditions.renamesBlocksInStories(usage);

    await schemaCommand.parseAsync([
      "node",
      "test",
      "rollback",
      CHANGESET_PATH,
      "--space",
      DEFAULT_SPACE,
      "--yes",
    ]);

    expect(writes).toEqual([{ name: "page", updateContent: true }]);
    expect(usage).toEqual({ landing: 0, page: 138 });
    expect(console.warn).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining(
        "Renamed landing back to page in the space, along with the stories and folders that use it.",
      ),
    );
  });

  it("should warn with a renameBlock migration when the space stops renaming a block back in its stories", async () => {
    vi.mocked(delay).mockImplementation(async (ms) => {
      vi.setSystemTime(Date.now() + ms);
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    const landing = makeMockComponent({ name: "landing" });
    const before = { ...landing, name: "page" };
    preconditions.hasChangeset(
      makeChangeset([
        { type: "component", name: "landing", action: "update", before, after: { ...landing } },
      ]),
    );
    preconditions.hasRemoteComponents([landing]);
    preconditions.hasRemoteFolders();
    preconditions.hasRemoteDatasources();
    preconditions.hasRemoteTags();
    preconditions.renamesBlocksInStories({ landing: 3 }, { stalls: true });
    const startedAt = Date.now();

    await schemaCommand.parseAsync([
      "node",
      "test",
      "rollback",
      CHANGESET_PATH,
      "--space",
      DEFAULT_SPACE,
      "--yes",
    ]);

    const waited = Date.now() - startedAt;
    vi.useRealTimers();
    expect(waited).toBeGreaterThanOrEqual(RENAME_STALL_MS);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        "3 stories still use landing: the space stopped renaming the block back to page in them. Rename it there with a content migration that holds renameBlock({ block: 'landing', to: 'page' }), written without a .before.ts snapshot (storyblok migrations generate page --format typed --schema <entry-file> --no-snapshot --space 12345), then run it with storyblok migrations run --space 12345. The entry file is a schema that names the block page, as before the push.",
      ),
    );
    expect(console.error).not.toHaveBeenCalledWith(
      expect.stringContaining("along with the stories and folders"),
    );
  });

  it("should fail and say the block is back under its old name when the space doesn't rename it in its stories in time", async () => {
    vi.mocked(delay).mockImplementation(async (ms) => {
      vi.setSystemTime(Date.now() + ms);
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    const landing = makeMockComponent({ name: "landing" });
    preconditions.hasChangeset(
      makeChangeset([
        {
          type: "component",
          name: "landing",
          action: "update",
          before: { ...landing, name: "page" },
          after: { ...landing },
        },
      ]),
    );
    preconditions.hasRemoteComponents([landing]);
    preconditions.hasRemoteFolders();
    preconditions.hasRemoteDatasources();
    preconditions.hasRemoteTags();
    preconditions.renamesBlocksInStories({ landing: 100_000 }, { renamedPerPoll: 1 });

    await schemaCommand.parseAsync([
      "node",
      "test",
      "rollback",
      CHANGESET_PATH,
      "--space",
      DEFAULT_SPACE,
      "--yes",
    ]);

    vi.useRealTimers();
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining(
        "The space is still renaming landing to page in the stories that use it. The rollback renamed the block back to page and applied every other change, and the space goes on renaming it in the background.",
      ),
    );
    expect(console.error).not.toHaveBeenCalledWith(
      expect.stringContaining("along with the stories and folders"),
    );
  });

  it("should roll back a delete by recreating the component", async () => {
    const comp = makeMockComponent({ name: "footer" });
    preconditions.hasChangeset(
      makeChangeset([{ type: "component", name: "footer", action: "delete", before: { ...comp } }]),
    );
    preconditions.confirmsPrompt();
    preconditions.hasEmptyRemote();
    preconditions.canCreateComponents();

    await schemaCommand.parseAsync([
      "node",
      "test",
      "rollback",
      CHANGESET_PATH,
      "--space",
      DEFAULT_SPACE,
    ]);

    const files = Object.keys(vol.toJSON());
    expect(files.some((f) => f.includes("schema/changesets/") && f !== CHANGESET_PATH)).toBe(true);
  });

  const savedChangesets = () =>
    Object.keys(vol.toJSON()).filter((f) =>
      f.startsWith(stripDriveLetter(resolveCommandPath(CHANGESETS_DIR))),
    );

  const savedRollbackChangeset = (): string => {
    const saved = savedChangesets().find((f) => f !== stripDriveLetter(CHANGESET_PATH));
    if (!saved) {
      throw new Error("No rollback changeset was saved");
    }
    return saved;
  };

  const rollBack = (...args: string[]) =>
    schemaCommand.parseAsync(["node", "test", "rollback", ...args, "--space", DEFAULT_SPACE]);

  it("should restore an updated datasource when the rollback itself is rolled back", async () => {
    const pushed = { id: 5, name: "Colors", slug: "colours", dimensions: [] };
    preconditions.hasChangeset(
      makeChangeset([
        {
          type: "datasource",
          name: "Colors",
          action: "update",
          before: { ...pushed, slug: "colors" },
          after: { name: "Colors", slug: "colours" },
        },
      ]),
    );
    preconditions.hasRemoteComponents([]);
    preconditions.hasRemoteFolders();
    preconditions.hasRemoteTags();
    preconditions.hasRemoteDatasources([pushed]);
    const updates: { name?: string; slug?: string }[] = [];
    server.use(
      http.patch(
        `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/datasources/5`,
        async ({ request }) => {
          updates.push(((await request.json()) as { datasource: object }).datasource);
          return HttpResponse.json({ datasource: pushed });
        },
      ),
    );

    await rollBack(CHANGESET_PATH, "--yes");
    await rollBack(savedRollbackChangeset(), "--yes");

    expect(updates).toEqual([
      expect.objectContaining({ name: "Colors", slug: "colors" }),
      expect.objectContaining({ name: "Colors", slug: "colours" }),
    ]);
  });

  it("should recreate a deleted block when the rollback itself is rolled back", async () => {
    const comp = makeMockComponent({ name: "hero" });
    preconditions.hasChangeset(
      makeChangeset([{ type: "component", name: "hero", action: "create", after: { ...comp } }]),
    );
    preconditions.hasRemoteComponents([comp]);
    preconditions.hasRemoteFolders();
    preconditions.hasRemoteDatasources();
    preconditions.hasRemoteTags();
    preconditions.canDeleteComponents();
    const created: { name?: string }[] = [];
    server.use(
      http.post(
        `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components`,
        async ({ request }) => {
          const { component } = (await request.json()) as { component: { name?: string } };
          created.push(component);
          return HttpResponse.json({ component: { id: getID(), ...component } });
        },
      ),
    );

    await rollBack(CHANGESET_PATH, "--yes");
    preconditions.hasRemoteComponents([]);
    await rollBack(savedRollbackChangeset(), "--yes");

    expect(created).toEqual([expect.objectContaining({ name: "hero" })]);
  });

  it("should rename the block again when a rollback that renamed it back is rolled back", async () => {
    const landing = makeMockComponent({ name: "landing" });
    preconditions.hasChangeset(
      makeChangeset([
        {
          type: "component",
          name: "landing",
          action: "update",
          before: { ...landing, name: "page" },
          after: { ...landing },
        },
      ]),
    );
    preconditions.hasRemoteComponents([landing]);
    preconditions.hasRemoteFolders();
    preconditions.hasRemoteDatasources();
    preconditions.hasRemoteTags();
    const usage: Record<string, number> = { landing: 138 };
    const writes = preconditions.renamesBlocksInStories(usage);

    await rollBack(CHANGESET_PATH, "--yes");
    preconditions.hasRemoteComponents([{ ...landing, name: "page" }]);
    await rollBack(savedRollbackChangeset(), "--yes");

    expect(writes).toEqual([
      { name: "page", updateContent: true },
      { name: "landing", updateContent: true },
    ]);
    expect(usage).toEqual({ landing: 138, page: 0 });
    expect(console.error).not.toHaveBeenCalledWith(
      expect.stringContaining("Nothing left to roll back"),
    );
  });

  it("should skip a block that no longer exists and save no changeset", async () => {
    preconditions.hasChangeset(
      makeChangeset([
        { type: "component", name: "hero", action: "create", after: { name: "hero" } },
      ]),
    );
    preconditions.hasEmptyRemote();

    await rollBack(CHANGESET_PATH, "--yes");

    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("component 'hero'"));
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("Nothing left to roll back."),
    );
    expect(savedChangesets()).toEqual([stripDriveLetter(CHANGESET_PATH)]);
  });

  it("should list the changes it would skip in dry-run mode", async () => {
    preconditions.hasChangeset(
      makeChangeset([
        { type: "component", name: "hero", action: "create", after: { name: "hero" } },
      ]),
    );
    preconditions.hasEmptyRemote();

    await rollBack(CHANGESET_PATH, "--dry-run");

    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("component 'hero'"));
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("Nothing left to roll back."),
    );
  });

  it("should count only the changes it will apply in the confirmation prompt", async () => {
    const teaser = makeMockComponent({ name: "teaser" });
    preconditions.hasChangeset(
      makeChangeset([
        { type: "component", name: "hero", action: "create", after: { name: "hero" } },
        { type: "component", name: "teaser", action: "create", after: { ...teaser } },
      ]),
    );
    preconditions.hasRemoteSchema([teaser]);
    preconditions.cancelsPrompt();

    await rollBack(CHANGESET_PATH);

    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        message: `Apply rollback of 1 change(s) from ${basename(CHANGESET_PATH)}?`,
      }),
      expect.anything(),
    );
  });

  it("should leave blocks a failed rollback didn't restore to their pre-push state for migrations", async () => {
    const pushedTeaser = makeMockComponent({ name: "teaser" });
    const pushedHero = makeMockComponent({ name: "hero" });
    const flags = { is_root: false, is_nestable: true };
    const teaserBefore = {
      ...pushedTeaser,
      ...flags,
      schema: { headline: { type: "text" as const, pos: 0 } },
    };
    const heroBefore = {
      ...pushedHero,
      ...flags,
      schema: { subtitle: { type: "text" as const, pos: 0 } },
    };
    preconditions.hasChangeset(
      makeChangeset(
        [
          {
            type: "component",
            name: "teaser",
            action: "update",
            before: teaserBefore,
            after: { ...pushedTeaser },
          },
          {
            type: "component",
            name: "hero",
            action: "update",
            before: heroBefore,
            after: { ...pushedHero },
          },
        ],
        {
          remote: { components: [teaserBefore, heroBefore], componentFolders: [], datasources: [] },
        },
      ),
    );
    preconditions.hasRemoteComponents([pushedTeaser, pushedHero]);
    preconditions.hasRemoteFolders();
    preconditions.hasRemoteDatasources();
    preconditions.hasRemoteTags();
    server.use(
      http.put(
        `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components/:id`,
        async ({ params, request }) => {
          if (String(params.id) === String(pushedHero.id)) {
            return HttpResponse.json({ message: "Internal Server Error" }, { status: 500 });
          }
          const body = (await request.json()) as { component: MockComponent };
          return HttpResponse.json({ component: body.component });
        },
      ),
    );

    await rollBack(CHANGESET_PATH, "--yes");

    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("Failed to apply rollback"));
    const hero = await latestPushChanging(undefined, DEFAULT_SPACE, "hero");
    expect(hero?.components.find(({ name }) => name === "hero")?.schema).toEqual(heroBefore.schema);
    const teaser = await latestPushChanging(undefined, DEFAULT_SPACE, "teaser");
    expect(teaser?.components.find(({ name }) => name === "teaser")?.schema).toEqual(
      pushedTeaser.schema,
    );
  });

  it("should mark a failed rename back as failed when the rollback deleted a block of the same name", async () => {
    const renamed = makeMockComponent({ name: "hero_v2" });
    const created = makeMockComponent({ name: "hero" });
    preconditions.hasChangeset(
      makeChangeset([
        {
          type: "component",
          name: "hero_v2",
          action: "update",
          before: { ...renamed, name: "hero" },
          after: { ...renamed },
        },
        { type: "component", name: "hero", action: "create", after: { ...created } },
      ]),
    );
    preconditions.hasRemoteSchema([renamed, created]);
    preconditions.canDeleteComponents();
    server.use(
      http.put(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components/:id`, () =>
        HttpResponse.json({ message: "Internal Server Error" }, { status: 500 }),
      ),
    );

    await rollBack(CHANGESET_PATH, "--yes");

    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("Failed to apply rollback"));
    const saved = JSON.parse(String(vol.readFileSync(savedRollbackChangeset(), "utf-8")));
    expect(saved.changes).toEqual([
      expect.objectContaining({ name: "hero", action: "update", failed: true }),
      expect.not.objectContaining({ failed: true }),
    ]);
    expect(saved.changes[1]).toMatchObject({ name: "hero", action: "delete" });
  });

  it("should save the rollback changeset when the rollback fails midway", async () => {
    const comp = makeMockComponent({ name: "hero" });
    preconditions.hasChangeset(
      makeChangeset([{ type: "component", name: "hero", action: "create", after: { ...comp } }]),
    );
    preconditions.hasRemoteComponents([comp]);
    preconditions.hasRemoteFolders();
    preconditions.hasRemoteDatasources();
    preconditions.hasRemoteTags();
    preconditions.failsToDeleteComponents();

    await rollBack(CHANGESET_PATH, "--yes");

    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("Failed to apply rollback"));
    const rollbackChangeset = basename(savedRollbackChangeset());
    const changesetsDir = relative(process.cwd(), resolveCommandPath(CHANGESETS_DIR));
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        `The rollback stopped partway. Rollback changeset ${rollbackChangeset} records the space as it was before the rollback, and --latest now selects it. To finish the rollback, run storyblok schema rollback ${join(changesetsDir, basename(CHANGESET_PATH))} --space ${DEFAULT_SPACE}. To undo the applied changes, run storyblok schema rollback ${join(changesetsDir, rollbackChangeset)} --space ${DEFAULT_SPACE}.`,
      ),
    );
  });

  it("should update a deleted block that already exists again instead of creating it", async () => {
    const footer = makeMockComponent({ name: "footer" });
    preconditions.hasChangeset(
      makeChangeset([
        { type: "component", name: "footer", action: "delete", before: { ...footer } },
      ]),
    );
    preconditions.hasRemoteComponents([footer]);
    preconditions.hasRemoteFolders();
    preconditions.hasRemoteDatasources();
    preconditions.hasRemoteTags();
    const updated: string[] = [];
    server.use(
      http.put(
        `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components/:id`,
        ({ params }) => {
          updated.push(String(params.id));
          return HttpResponse.json({ component: footer });
        },
      ),
    );

    await rollBack(CHANGESET_PATH, "--yes");

    expect(updated).toEqual([String(footer.id)]);
  });

  it("should keep a block folder that existed before the rollback when the rollback is rolled back", async () => {
    const oldFolder = { id: 1, uuid: "g-old", name: "Layout", parent_uuid: null };
    const liveFolder = { ...oldFolder, id: 7, uuid: "g-live" };
    const hero = makeMockComponent({ name: "hero" });
    preconditions.hasChangeset(
      makeChangeset([
        { type: "folder", name: "layout", action: "delete", before: oldFolder },
        {
          type: "component",
          name: "hero",
          action: "delete",
          before: { ...hero, component_group_uuid: "g-old" },
        },
      ]),
    );
    preconditions.hasRemoteComponents([]);
    preconditions.hasRemoteFolders([liveFolder]);
    preconditions.hasRemoteDatasources();
    preconditions.hasRemoteTags();
    preconditions.canDeleteComponents();
    const createdComponents: { component_group_uuid?: string }[] = [];
    server.use(
      http.post(
        `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components`,
        async ({ request }) => {
          const { component } = (await request.json()) as { component: object };
          createdComponents.push(component);
          return HttpResponse.json({ component: { id: hero.id, ...component } });
        },
      ),
    );
    const deletedFolders: string[] = [];
    server.use(
      http.delete(
        `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/component_groups/:id`,
        ({ params }) => {
          deletedFolders.push(String(params.id));
          return HttpResponse.json({});
        },
      ),
    );

    await rollBack(CHANGESET_PATH, "--yes");
    preconditions.hasRemoteComponents([
      { ...hero, component_group_uuid: "g-live" } as MockComponent,
    ]);
    await rollBack(savedRollbackChangeset(), "--yes");

    expect(createdComponents).toEqual([
      expect.objectContaining({ component_group_uuid: "g-live" }),
    ]);
    expect(deletedFolders).toEqual([]);
  });

  it("should refuse a changeset without the state to restore", async () => {
    preconditions.hasChangeset(
      makeChangeset([
        { type: "component", name: "hero", action: "update", after: { name: "hero" } },
      ]),
    );

    await rollBack(CHANGESET_PATH, "--yes");

    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("does not record the state to restore for component 'hero'"),
    );
    expect(savedChangesets()).toEqual([stripDriveLetter(CHANGESET_PATH)]);
  });

  it("should refuse a changeset recorded for another space", async () => {
    preconditions.hasChangeset(
      makeChangeset(
        [{ type: "component", name: "hero", action: "create", after: { name: "hero" } }],
        {
          spaceId: OTHER_SPACE,
        },
      ),
    );

    await rollBack(CHANGESET_PATH, "--dry-run");

    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining(`recorded for space ${OTHER_SPACE}, not space ${DEFAULT_SPACE}`),
    );
  });

  describe("selecting a changeset", () => {
    const heroCreated = makeChangeset([
      { type: "component", name: "hero", action: "create", after: { name: "hero" } },
    ]);
    const newerFiles = {
      [changesetPath("20260411120000")]: makeChangeset([]),
      [changesetPath("20260412120000")]: { ...heroCreated, spaceId: OTHER_SPACE },
      [changesetPath("20260413120000")]: "not json",
    };

    it("should skip changesets without changes, of other spaces, and unreadable ones with --latest", async () => {
      preconditions.hasChangesetFiles({ [CHANGESET_PATH]: heroCreated, ...newerFiles });
      preconditions.hasEmptyRemote();

      await rollBack("--latest", "--dry-run");

      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining("Skipped 20260413120000.json"),
      );
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining("Using latest changeset: 20260410120000.json"),
      );
    });

    it("should offer only changesets of the space that have changes", async () => {
      preconditions.hasChangesetFiles({ [CHANGESET_PATH]: heroCreated, ...newerFiles });
      preconditions.hasEmptyRemote();
      vi.mocked(select).mockResolvedValue(CHANGESET_PATH);

      await rollBack("--dry-run");

      expect(select).toHaveBeenCalledWith(
        expect.objectContaining({
          choices: [{ name: "20260410120000.json (1 change(s))", value: CHANGESET_PATH }],
        }),
        expect.anything(),
      );
    });

    it("should warn when no changeset has changes for the space", async () => {
      preconditions.hasChangesetFiles(newerFiles);

      await rollBack("--latest");

      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining(`No changesets with changes found for space ${DEFAULT_SPACE}`),
      );
    });
  });

  it("should warn when changeset has no changes", async () => {
    preconditions.hasChangeset(makeChangeset([]));

    await schemaCommand.parseAsync([
      "node",
      "test",
      "rollback",
      CHANGESET_PATH,
      "--space",
      DEFAULT_SPACE,
    ]);

    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("nothing to roll back"));
  });

  it("should list changesets and prompt when no file is specified", async () => {
    const comp = makeMockComponent({ name: "hero" });
    const changeset = makeChangeset([
      { type: "component", name: "hero", action: "create", after: { ...comp } },
    ]);
    vol.fromJSON({
      [CHANGESET_PATH]: JSON.stringify(changeset),
    });
    vi.mocked(select).mockResolvedValue(CHANGESET_PATH);
    preconditions.hasRemoteSchema([comp]);
    await schemaCommand.parseAsync([
      "node",
      "test",
      "rollback",
      "--space",
      DEFAULT_SPACE,
      "--dry-run",
    ]);

    expect(select).toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("Dry run"));
  });

  it("should warn when no changesets are found", async () => {
    vol.fromJSON({});

    await schemaCommand.parseAsync(["node", "test", "rollback", "--space", DEFAULT_SPACE]);

    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("No changesets with changes"),
    );
  });

  it("should skip confirmation prompt with --yes", async () => {
    const comp = makeMockComponent({ name: "hero" });
    preconditions.hasChangeset(
      makeChangeset([{ type: "component", name: "hero", action: "create", after: { ...comp } }]),
    );
    preconditions.hasRemoteComponents([comp]);
    preconditions.hasRemoteFolders();
    preconditions.hasRemoteDatasources();
    preconditions.hasRemoteTags();
    preconditions.canDeleteComponents();

    await schemaCommand.parseAsync([
      "node",
      "test",
      "rollback",
      CHANGESET_PATH,
      "--space",
      DEFAULT_SPACE,
      "--yes",
    ]);

    expect(confirm).not.toHaveBeenCalled();
    // Verify rollback was executed (changeset saved)
    const files = Object.keys(vol.toJSON());
    expect(files.some((f) => f.includes("schema/changesets/") && f !== CHANGESET_PATH)).toBe(true);
  });

  it("should prompt for confirmation without --yes", async () => {
    const comp = makeMockComponent({ name: "hero" });
    preconditions.hasChangeset(
      makeChangeset([{ type: "component", name: "hero", action: "create", after: { ...comp } }]),
    );
    preconditions.confirmsPrompt();
    preconditions.hasRemoteComponents([comp]);
    preconditions.hasRemoteFolders();
    preconditions.hasRemoteDatasources();
    preconditions.hasRemoteTags();
    preconditions.canDeleteComponents();

    await schemaCommand.parseAsync([
      "node",
      "test",
      "rollback",
      CHANGESET_PATH,
      "--space",
      DEFAULT_SPACE,
    ]);

    expect(confirm).toHaveBeenCalled();
  });

  it("should auto-select the most recent changeset with --latest", async () => {
    const comp = makeMockComponent({ name: "hero" });
    const changeset = makeChangeset([
      { type: "component", name: "hero", action: "create", after: { ...comp } },
    ]);
    vol.fromJSON({
      [CHANGESET_PATH]: JSON.stringify(changeset),
    });
    preconditions.hasRemoteSchema([comp]);

    await schemaCommand.parseAsync([
      "node",
      "test",
      "rollback",
      "--space",
      DEFAULT_SPACE,
      "--latest",
      "--dry-run",
    ]);

    expect(select).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("Dry run"));
  });

  it("should warn when --latest is used but no changesets exist", async () => {
    vol.fromJSON({});

    await schemaCommand.parseAsync([
      "node",
      "test",
      "rollback",
      "--space",
      DEFAULT_SPACE,
      "--latest",
    ]);

    expect(select).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("No changesets with changes"),
    );
  });

  it("should handle API errors gracefully", async () => {
    const comp = makeMockComponent({ name: "hero" });
    preconditions.hasChangeset(
      makeChangeset([{ type: "component", name: "hero", action: "create", after: { ...comp } }]),
    );
    preconditions.confirmsPrompt();
    server.use(
      http.get(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components`, () =>
        HttpResponse.json({ message: "Internal Server Error" }, { status: 500 }),
      ),
    );

    await schemaCommand.parseAsync([
      "node",
      "test",
      "rollback",
      CHANGESET_PATH,
      "--space",
      DEFAULT_SPACE,
    ]);

    expect(console.error).toHaveBeenCalled();
  });
});
