import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { vol } from "memfs";
import { confirm, select } from "@inquirer/prompts";

import "../index";
import { schemaCommand } from "../command";
import { DEFAULT_SPACE, getID } from "../../__tests__/helpers";
import type { ChangesetData } from "../types";
import { delay } from "../../../utils/fetch";
import { RENAME_STALL_MS } from "../rename-block";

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

const CHANGESET_PATH = `.storyblok/schema/changesets/2026-04-10T12-00-00-000Z.json`;

const server = setupServer();

const preconditions = {
  hasChangeset(changeset: ChangesetData) {
    vol.fromJSON({
      [CHANGESET_PATH]: JSON.stringify(changeset),
    });
  },
  hasRemoteComponents(components: MockComponent[]) {
    server.use(
      http.get(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components`, () =>
        HttpResponse.json({ components }),
      ),
    );
  },
  hasRemoteFolders() {
    server.use(
      http.get(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/component_groups`, () =>
        HttpResponse.json({ component_groups: [] }),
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
    this.hasRemoteComponents([]);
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
    let pending: { from: string; to: string } | undefined;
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
        if (last?.updateContent && !pending) pending = { from: block, to: last.name };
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
    preconditions.hasEmptyRemote();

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

  const savedRollbackChangeset = (): string => {
    const saved = Object.keys(vol.toJSON()).find(
      (f) => f.includes("schema/changesets/") && !f.endsWith(CHANGESET_PATH),
    );
    if (!saved) {
      throw new Error("No rollback changeset was saved");
    }
    return saved;
  };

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

    const rollBack = (file: string) =>
      schemaCommand.parseAsync([
        "node",
        "test",
        "rollback",
        file,
        "--space",
        DEFAULT_SPACE,
        "--yes",
      ]);
    await rollBack(CHANGESET_PATH);
    await rollBack(savedRollbackChangeset());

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

    const rollBack = (file: string) =>
      schemaCommand.parseAsync([
        "node",
        "test",
        "rollback",
        file,
        "--space",
        DEFAULT_SPACE,
        "--yes",
      ]);
    await rollBack(CHANGESET_PATH);
    preconditions.hasRemoteComponents([]);
    await rollBack(savedRollbackChangeset());

    expect(created).toEqual([expect.objectContaining({ name: "hero" })]);
  });

  it("should skip changesets without changes with --latest", async () => {
    const comp = makeMockComponent({ name: "hero" });
    vol.fromJSON({
      [CHANGESET_PATH]: JSON.stringify(
        makeChangeset([{ type: "component", name: "hero", action: "create", after: { ...comp } }]),
      ),
      ".storyblok/schema/changesets/2026-04-11T12-00-00-000Z.json": JSON.stringify(
        makeChangeset([]),
      ),
    });

    await schemaCommand.parseAsync([
      "node",
      "test",
      "rollback",
      "--latest",
      "--dry-run",
      "--space",
      DEFAULT_SPACE,
    ]);

    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("Using latest changeset: 2026-04-10T12-00-00-000Z.json"),
    );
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
    preconditions.hasEmptyRemote();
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

    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("No changesets found"));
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
    preconditions.hasEmptyRemote();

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
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("No changesets found"));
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
