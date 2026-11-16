import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { vol } from "memfs";
import { confirm } from "@inquirer/prompts";
import { defineDatasource } from "@storyblok/schema";

import "../index";
import "../../migrations/index";
import { schemaCommand } from "../command";
import { migrationsCommand } from "../../migrations/command";
import type { SchemaData } from "../types";
import { DEFAULT_SPACE, getID } from "../../__tests__/helpers";

import { loadSchema } from "../load-schema";
import { delay } from "../../../utils/fetch";
import { RENAME_STALL_MS, RENAME_TIMEOUT_MS } from "../rename-block";
import { getProgram } from "../../../program";
import * as filesystem from "../../../utils/filesystem";

// loadSchema uses jiti to dynamically import TypeScript entry files at runtime.
// jiti cannot resolve @storyblok/schema imports in the test environment, so we
// mock this module and provide schema data directly via preconditions.
vi.mock("../load-schema", () => ({
  loadSchema: vi.fn(),
}));

// Waiting for the space to rename a block in its stories polls with `delay`,
// which here moves the faked clock instead of waiting.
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
  is_root?: boolean;
  is_nestable?: boolean;
}

interface MockFolder {
  id: number;
  name: string;
  uuid: string;
}

interface MockDatasource {
  id: number;
  name: string;
  slug: string;
  created_at: string;
  updated_at: string;
  dimensions?: { id?: number; name: string; entry_value: string }[];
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

function makeMockDatasource(overrides: Partial<MockDatasource> = {}): MockDatasource {
  const id = getID();
  return {
    id,
    name: `DS-${id}`,
    slug: `ds-${id}`,
    created_at: "2024-01-01",
    updated_at: "2024-01-01",
    ...overrides,
  };
}

const server = setupServer();

const preconditions = {
  hasLocalSchema(
    schema: Pick<SchemaData, "components" | "datasources"> & Partial<Pick<SchemaData, "folders">>,
  ) {
    vi.mocked(loadSchema).mockResolvedValue({ folders: [], ...schema });
  },
  hasRemoteComponents(components: MockComponent[]) {
    server.use(
      http.get(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components`, () =>
        HttpResponse.json({ components }),
      ),
    );
  },
  hasRemoteFolders(folders: MockFolder[]) {
    server.use(
      http.get(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/component_groups`, () =>
        HttpResponse.json({ component_groups: folders }),
      ),
    );
  },
  hasRemoteDatasources(datasources: MockDatasource[]) {
    server.use(
      http.get(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/datasources`, () =>
        HttpResponse.json({ datasources }),
      ),
    );
  },
  hasRemoteTags(internalTags: { id: number; name: string }[]) {
    server.use(
      http.get(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/internal_tags`, () =>
        HttpResponse.json({ internal_tags: internalTags }),
      ),
    );
  },
  hasEmptyRemote() {
    this.hasRemoteComponents([]);
    this.hasRemoteFolders([]);
    this.hasRemoteDatasources([]);
    this.hasRemoteTags([]);
  },
  canCreateComponents(components: MockComponent[]) {
    const created = components.map((c) => ({ ...c, id: getID() }));
    server.use(
      http.post(
        `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components`,
        async ({ request }) => {
          const body = (await request.json()) as { component: { name: string } };
          const match = created.find((c) => c.name === body.component.name);
          return HttpResponse.json({ component: match ?? created[0] });
        },
      ),
    );
    return created;
  },
  failsToUpdateComponents() {
    server.use(
      http.put(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components/:id`, () =>
        HttpResponse.json({ error: "Server error" }, { status: 500 }),
      ),
    );
  },
  /**
   * Updates `updated` and rejects every other component, as a partially failing
   * push does. Later reads return `readBack`, such as the block as an editor
   * changed it after the update.
   */
  updatesOnlyComponent(updated: MockComponent, remote: MockComponent[], readBack = updated) {
    let components = remote;
    server.use(
      http.get(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components`, () =>
        HttpResponse.json({ components }),
      ),
      http.put(
        `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components/:id`,
        ({ params }) => {
          if (Number(params.id) !== updated.id) {
            return HttpResponse.json({ error: "Unprocessable" }, { status: 422 });
          }
          components = components.map((c) => (c.id === updated.id ? readBack : c));
          return HttpResponse.json({ component: updated });
        },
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
  canDeleteComponents() {
    server.use(
      http.delete(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components/:id`, () =>
        HttpResponse.json({}),
      ),
    );
  },
  canCreateDatasources(datasources: MockDatasource[]) {
    const created = datasources.map((d) => ({ ...d, id: getID() }));
    server.use(
      http.post(
        `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/datasources`,
        async ({ request }) => {
          const body = (await request.json()) as { datasource: { name: string } };
          const match = created.find((d) => d.name === body.datasource.name);
          return HttpResponse.json({ datasource: match ?? created[0] });
        },
      ),
    );
    return created;
  },
  canDeleteDatasources() {
    server.use(
      http.delete(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/datasources/:id`, () =>
        HttpResponse.json({}),
      ),
    );
  },
  failsToFetchRemote() {
    server.use(
      http.get(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components`, () =>
        HttpResponse.json({ message: "Internal Server Error" }, { status: 500 }),
      ),
    );
  },
  async hasDuplicateBlockNamesInEntryFile() {
    // Runs the real classifier so the aborting error is the production one; it
    // never touches jiti, only the already-loaded module exports below.
    const { classifyExports } =
      await vi.importActual<typeof import("../load-schema")>("../load-schema");
    vi.mocked(loadSchema).mockImplementation(async () =>
      classifyExports({
        a: { name: "hero", fields: [{ name: "headline", type: "text" }] },
        b: { name: "hero", fields: [{ name: "subline", type: "text" }] },
      }),
    );
  },
  /**
   * Stories by the blocks they contain, and story folders. A folder restricts
   * content types through `default_root` and `content.content_types`.
   */
  hasStories(
    usage: Record<string, number>,
    folders: {
      id: number;
      full_slug: string;
      default_root?: string;
      content_types?: string[];
    }[] = [],
  ) {
    const folderUpdates: { id: number; story: Record<string, unknown> }[] = [];
    const storyFolder = (folder: (typeof folders)[number]) => ({
      id: folder.id,
      name: folder.full_slug,
      slug: folder.full_slug,
      full_slug: folder.full_slug,
      is_folder: true,
      default_root: folder.default_root,
      content: { content_types: folder.content_types ?? [], lock_subfolders_content_types: false },
    });
    server.use(
      http.get(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/stories`, ({ request }) => {
        const params = new URL(request.url).searchParams;
        if (params.get("folder_only") === "true") {
          return HttpResponse.json(
            { stories: folders.map(({ id, full_slug }) => ({ id, full_slug, is_folder: true })) },
            { headers: { Total: String(folders.length), "Per-Page": "100" } },
          );
        }
        const total = usage[params.get("contain_component") ?? ""] ?? 0;
        return HttpResponse.json({ stories: [] }, { headers: { Total: String(total) } });
      }),
      http.get(
        `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/stories/:id`,
        ({ params }) => {
          const folder = folders.find((candidate) => candidate.id === Number(params.id));
          return folder
            ? HttpResponse.json({ story: storyFolder(folder) })
            : HttpResponse.json({ error: "Not Found" }, { status: 404 });
        },
      ),
      http.put(
        `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/stories/:id`,
        async ({ request, params }) => {
          const body = (await request.json()) as { story: Record<string, unknown> };
          folderUpdates.push({ id: Number(params.id), story: body.story });
          return HttpResponse.json({ story: { id: Number(params.id), ...body.story } });
        },
      ),
    );
    return folderUpdates;
  },
  failsToCountStories(status: number) {
    server.use(
      http.get(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/stories`, () =>
        HttpResponse.json({ error: "Stories unavailable" }, { status }),
      ),
    );
  },
  confirmsMigrations() {
    vi.mocked(confirm).mockResolvedValue(true);
  },
  declinesPrompt() {
    vi.mocked(confirm).mockResolvedValue(false);
  },
};

function writtenFile(suffix: string): string | undefined {
  return Object.entries(vol.toJSON()).find(([file]) => file.endsWith(suffix))?.[1] ?? undefined;
}

/** The text of each run of line comments in `source`, wrapped lines joined. */
function commentsIn(source: string | undefined): string[] {
  const blocks = (source ?? "").split(/\n(?!\s*\/\/)/);
  return blocks.flatMap((block) => {
    const lines = [...block.matchAll(/^\s*\/\/ (.*)$/gm)].map((match) => match[1]);
    return lines.length > 0 ? [lines.join(" ")] : [];
  });
}

/** The questions a dry run says schema push would ask. */
function dryRunQuestions(): string {
  const [message] =
    vi
      .mocked(console.error)
      .mock.calls.find(([text]) => String(text).includes("Without --dry-run, schema push asks")) ??
    [];
  return String(message ?? "");
}

function migrationFiles(): string[] {
  return Object.keys(vol.toJSON())
    .filter((file) => file.includes(`migrations/${DEFAULT_SPACE}/`))
    .sort();
}

describe("schema push command", () => {
  beforeAll(() => server.listen({ onUnhandledRequest: "error" }));

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-16T09:05:03Z"));
    vi.mocked(delay).mockImplementation(async (ms) => {
      vi.setSystemTime(Date.now() + ms);
    });
    preconditions.hasStories({});
    Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  });

  afterEach(() => {
    vi.resetAllMocks();
    vi.clearAllMocks();
    vol.reset();
    server.resetHandlers();
    getProgram().setOptionValueWithSource("path", undefined, "default");
    const pushCmd = schemaCommand.commands.find((command) => command.name() === "push");
    pushCmd?.setOptionValueWithSource("legacy", undefined, "default");
    pushCmd?.setOptionValueWithSource("before", true, "default");
    pushCmd?.setOptionValueWithSource("path", undefined, "default");
    pushCmd?.setOptionValueWithSource("force", false, "default");
    pushCmd?.setOptionValueWithSource("yes", false, "default");
    pushCmd?.setOptionValueWithSource("rename", [], "default");
    pushCmd?.setOptionValueWithSource("renameBlock", [], "default");
    pushCmd?.setOptionValueWithSource("renames", true, "default");
    pushCmd?.setOptionValueWithSource("migrations", undefined, "default");
    pushCmd?.setOptionValueWithSource("typed", undefined, "default");
    pushCmd?.setOptionValueWithSource("dryRun", false, "default");
    pushCmd?.setOptionValueWithSource("delete", false, "default");
    Object.defineProperty(process.stdin, "isTTY", { value: undefined, configurable: true });
    vi.useRealTimers();
  });

  afterAll(() => server.close());

  it("should show diff and stop in dry-run mode", async () => {
    const localComp = makeMockComponent({ name: "hero" });
    preconditions.hasLocalSchema({
      components: [localComp] as any,
      datasources: [],
    });
    preconditions.hasEmptyRemote();

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--dry-run",
    ]);

    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("Dry run"));
    // msw is configured with onUnhandledRequest: 'error' and no POST/PUT/DELETE
    // handlers are registered, so any mutation attempt would fail the test.
  });

  it("should create new components when remote is empty", async () => {
    const localComp = makeMockComponent({ name: "hero" });
    preconditions.hasLocalSchema({
      components: [localComp] as any,
      datasources: [],
    });
    preconditions.hasEmptyRemote();
    preconditions.canCreateComponents([localComp]);

    await schemaCommand.parseAsync(["node", "test", "push", "schema.ts", "--space", DEFAULT_SPACE]);

    const files = Object.keys(vol.toJSON());
    expect(files.some((f) => f.includes("schema/changesets/"))).toBe(true);
    // Default: writes per-component local files so stories push can validate without a separate `components pull`.
    expect(files.some((f) => f.endsWith(`/components/${DEFAULT_SPACE}/hero.json`))).toBe(true);
  });

  it("should confirm the push after the advisory warnings", async () => {
    const localComp = makeMockComponent({ name: "hero" });
    const staleComp = makeMockComponent({ name: "footer" });
    preconditions.hasLocalSchema({
      components: [localComp] as any,
      datasources: [],
    });
    preconditions.hasRemoteComponents([staleComp]);
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);
    preconditions.canCreateComponents([localComp]);

    await schemaCommand.parseAsync(["node", "test", "push", "schema.ts", "--space", DEFAULT_SPACE]);

    const { calls, invocationCallOrder } = vi.mocked(console.error).mock;
    const confirmation = calls.findIndex(([message]) =>
      String(message).includes(`Schema pushed to space ${DEFAULT_SPACE}`),
    );
    const warnings = vi.mocked(console.warn).mock.invocationCallOrder;

    expect(warnings.length).toBeGreaterThan(0);
    expect(String(calls[confirmation]?.[0])).toContain("1 created");
    // The confirmation is the last thing the user sees, so a run that only
    // surfaced advisory warnings does not read as a failure.
    expect(invocationCallOrder[confirmation]).toBeGreaterThan(Math.max(...warnings));
  });

  it("should skip writing local component files when --no-write-components is used", async () => {
    const localComp = makeMockComponent({ name: "hero" });
    preconditions.hasLocalSchema({
      components: [localComp] as any,
      datasources: [],
    });
    preconditions.hasEmptyRemote();
    preconditions.canCreateComponents([localComp]);

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--no-write-components",
    ]);

    const files = Object.keys(vol.toJSON());
    expect(files.some((f) => f.endsWith(`/components/${DEFAULT_SPACE}/hero.json`))).toBe(false);
  });

  it("should not remove local stale files when --delete is combined with --no-write-components", async () => {
    const localComp = makeMockComponent({
      name: "hero",
      schema: { title: { type: "text", pos: 0 } },
    });
    const staleComp = makeMockComponent({ name: "footer" });
    // Pre-seed a local file for the stale component to verify it survives.
    vol.fromJSON({
      [`.storyblok/components/${DEFAULT_SPACE}/footer.json`]: JSON.stringify({
        name: "footer",
        schema: {},
      }),
    });
    preconditions.hasLocalSchema({
      components: [localComp] as any,
      datasources: [],
    });
    preconditions.hasRemoteComponents([localComp, staleComp]);
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);
    preconditions.canDeleteComponents();

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--delete",
      "--no-write-components",
    ]);

    const files = Object.keys(vol.toJSON());
    // Local stale file is preserved — the opt-out covers writes AND deletes.
    expect(files.some((f) => f.endsWith(`/components/${DEFAULT_SPACE}/footer.json`))).toBe(true);
    // And no new files are written either.
    expect(files.some((f) => f.endsWith(`/components/${DEFAULT_SPACE}/hero.json`))).toBe(false);
  });

  it("should not write local component files in --dry-run mode", async () => {
    const localComp = makeMockComponent({ name: "hero" });
    preconditions.hasLocalSchema({
      components: [localComp] as any,
      datasources: [],
    });
    preconditions.hasEmptyRemote();

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--dry-run",
    ]);

    const files = Object.keys(vol.toJSON());
    expect(files.some((f) => f.endsWith(`/components/${DEFAULT_SPACE}/hero.json`))).toBe(false);
  });

  it("should detect unchanged components and skip push", async () => {
    const comp = makeMockComponent({ name: "hero", schema: { title: { type: "text", pos: 0 } } });
    preconditions.hasLocalSchema({
      components: [comp] as any,
      datasources: [],
    });
    preconditions.hasRemoteComponents([comp]);
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);

    await schemaCommand.parseAsync(["node", "test", "push", "schema.ts", "--space", DEFAULT_SPACE]);

    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("nothing to push"));
    // Local files are still written so a fresh checkout can run `stories push`
    // even when the remote space is already in sync with the schema.
    const files = Object.keys(vol.toJSON());
    expect(files.some((f) => f.endsWith(`/components/${DEFAULT_SPACE}/hero.json`))).toBe(true);
  });

  it("should not save a changeset when there is nothing to push", async () => {
    const comp = makeMockComponent({ name: "hero", schema: { title: { type: "text", pos: 0 } } });
    preconditions.hasLocalSchema({ components: [comp] as any, datasources: [] });
    preconditions.hasRemoteComponents([comp]);
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);

    await schemaCommand.parseAsync(["node", "test", "push", "schema.ts", "--space", DEFAULT_SPACE]);

    const files = Object.keys(vol.toJSON());
    expect(files.filter((f) => f.includes("schema/changesets/"))).toEqual([]);
  });

  it("should show stale warning without --delete", async () => {
    const localComp = makeMockComponent({
      name: "hero",
      schema: { title: { type: "text", pos: 0 } },
    });
    const staleComp = makeMockComponent({ name: "footer" });
    preconditions.hasLocalSchema({
      components: [localComp] as any,
      datasources: [],
    });
    preconditions.hasRemoteComponents([localComp, staleComp]);
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);

    await schemaCommand.parseAsync(["node", "test", "push", "schema.ts", "--space", DEFAULT_SPACE]);

    // Stale entities appear in the diff output
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("stale"));
    // msw is configured with onUnhandledRequest: 'error' and no DELETE handlers
    // are registered, so any delete attempt would fail the test.
  });

  it("should delete stale entities with --delete", async () => {
    const localComp = makeMockComponent({
      name: "hero",
      schema: { title: { type: "text", pos: 0 } },
    });
    const staleComp = makeMockComponent({ name: "footer" });
    preconditions.hasLocalSchema({
      components: [localComp] as any,
      datasources: [],
    });
    preconditions.hasRemoteComponents([localComp, staleComp]);
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);
    preconditions.canDeleteComponents();

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--delete",
    ]);

    // Verify changeset only contains delete entries when --delete is set
    const changesetFile = Object.entries(vol.toJSON()).find(([filename]) =>
      filename.includes("schema/changesets/"),
    )?.[1];
    const changeset = JSON.parse(changesetFile ?? "{}");
    expect(changeset.changes.some((c: { action: string }) => c.action === "delete")).toBe(true);
  });

  it("should push components flat, neither setting nor clearing component groups", async () => {
    const comp = makeMockComponent({ name: "hero" });
    const ds = makeMockDatasource({ name: "Colors", slug: "colors" });

    preconditions.hasLocalSchema({
      components: [comp] as any,
      datasources: [ds] as any,
    });
    preconditions.hasEmptyRemote();
    preconditions.canCreateDatasources([ds]);

    let componentBody: { name: string; component_group_uuid?: string } | undefined;
    server.use(
      http.post(
        `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components`,
        async ({ request }) => {
          componentBody = ((await request.json()) as { component: typeof componentBody }).component;
          return HttpResponse.json({ component: { ...comp, id: getID() } });
        },
      ),
    );
    // No component_groups POST handler is registered, and msw errors on
    // unhandled requests — so any attempt to create a group would fail the test.

    await schemaCommand.parseAsync(["node", "test", "push", "schema.ts", "--space", DEFAULT_SPACE]);

    expect(componentBody?.name).toBe("hero");
    expect(componentBody?.component_group_uuid).toBeUndefined();
  });

  it("should update a datasource that already has dimensions without recreating them", async () => {
    const remoteDatasource = makeMockDatasource({
      name: "Colors",
      slug: "colors",
      dimensions: [
        { id: 10, name: "Light Mode", entry_value: "light" },
        { id: 11, name: "Dark Mode", entry_value: "dark" },
        { id: 12, name: "Sepia", entry_value: "sepia" },
      ],
    });
    const localDatasource = defineDatasource({
      name: "Colors",
      slug: "colors",
      dimensions: [
        { name: "Light", entry_value: "light" },
        { name: "Dark Mode", entry_value: "dark" },
        { name: "High Contrast", entry_value: "contrast" },
      ],
    });

    preconditions.hasLocalSchema({ components: [], datasources: [localDatasource] });
    preconditions.hasRemoteComponents([]);
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteTags([]);
    preconditions.hasRemoteDatasources([remoteDatasource]);

    let updateBody: { dimensions_attributes?: unknown[] } | undefined;
    server.use(
      http.patch(
        `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/datasources/${remoteDatasource.id}`,
        async ({ request }) => {
          updateBody = ((await request.json()) as { datasource: typeof updateBody }).datasource;
          return HttpResponse.json({ datasource: remoteDatasource });
        },
      ),
    );

    await schemaCommand.parseAsync(["node", "test", "push", "schema.ts", "--space", DEFAULT_SPACE]);

    expect(updateBody?.dimensions_attributes).toEqual([
      { id: 10, name: "Light", entry_value: "light" },
      { id: 11, name: "Dark Mode", entry_value: "dark" },
      { name: "High Contrast", entry_value: "contrast" },
      { id: 12, _destroy: true },
    ]);
  });

  describe("with a remote datasource that has dimensions", () => {
    const remoteDatasource = makeMockDatasource({
      name: "Colors",
      slug: "colors",
      dimensions: [
        { id: 10, name: "Light Mode", entry_value: "light" },
        { id: 11, name: "Dark Mode", entry_value: "dark" },
      ],
    });
    const datasourceUrl = `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/datasources/${remoteDatasource.id}`;

    const createdComponents: unknown[] = [];
    const pushColors = async (
      dimensions: { name: string; entry_value: string }[],
      components: MockComponent[] = [],
    ) => {
      preconditions.hasLocalSchema({
        components: components as any,
        datasources: [defineDatasource({ name: "Colors", slug: "colors", dimensions })],
      });
      createdComponents.length = 0;
      server.use(
        http.post(
          `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components`,
          async ({ request }) => {
            createdComponents.push(await request.json());
            return HttpResponse.json({ component: { ...components[0], id: getID() } });
          },
        ),
      );
      preconditions.hasRemoteComponents([]);
      preconditions.hasRemoteFolders([]);
      preconditions.hasRemoteTags([]);
      preconditions.hasRemoteDatasources([remoteDatasource]);

      const updateBodies: unknown[] = [];
      server.use(
        http.patch(datasourceUrl, async ({ request }) => {
          updateBodies.push(await request.json());
          return HttpResponse.json({ datasource: remoteDatasource });
        }),
      );

      await schemaCommand.parseAsync([
        "node",
        "test",
        "push",
        "schema.ts",
        "--space",
        DEFAULT_SPACE,
      ]);
      return updateBodies;
    };

    it("should not update a datasource whose dimensions only differ in order", async () => {
      const updateBodies = await pushColors([
        { name: "Dark Mode", entry_value: "dark" },
        { name: "Light Mode", entry_value: "light" },
      ]);

      expect(updateBodies).toEqual([]);
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("nothing to push"));
    });

    it("should warn that removing a dimension deletes the values entered for it", async () => {
      const updateBodies = await pushColors([{ name: "Light Mode", entry_value: "light" }]);

      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining(
          "Dimension 'Dark Mode' of datasource 'Colors' will be deleted along with the values entered for it.",
        ),
      );
      expect(updateBodies).toHaveLength(1);
    });

    it("should not warn about a dimension that is renamed in place", async () => {
      await pushColors([
        { name: "Light", entry_value: "light" },
        { name: "Dark Mode", entry_value: "dark" },
      ]);

      expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining("will be deleted"));
    });

    it("should refuse a dimension taking a value another remote dimension holds", async () => {
      const updateBodies = await pushColors([{ name: "Light Mode", entry_value: "dark" }]);

      expect(updateBodies).toEqual([]);
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining(
          "dimension 'Light Mode' (entry_value 'dark') uses the name 'Light Mode' still held by the existing dimension 'Light Mode' (entry_value 'light')",
        ),
      );
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("in two steps"));
    });

    it("should refuse before writing any other entity of the push", async () => {
      const updateBodies = await pushColors(
        [{ name: "Light Mode", entry_value: "dark" }],
        [makeMockComponent({ name: "hero" })],
      );

      expect(updateBodies).toEqual([]);
      expect(createdComponents).toEqual([]);
      expect(process.exitCode).toBe(2);
    });

    it("should refuse dimensions declared with the same value", async () => {
      const updateBodies = await pushColors([
        { name: "Light Mode", entry_value: "light" },
        { name: "Dark Mode", entry_value: "dark" },
        { name: "Night", entry_value: "dark" },
      ]);

      expect(updateBodies).toEqual([]);
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining(
          "Datasource 'Colors' declares more than one dimension with the entry_value 'dark'",
        ),
      );
      expect(console.error).not.toHaveBeenCalledWith(expect.stringContaining("in two steps"));
    });
  });

  it("should refuse a new datasource that declares dimensions with the same value", async () => {
    preconditions.hasLocalSchema({
      components: [],
      datasources: [
        defineDatasource({
          name: "Colors",
          slug: "colors",
          dimensions: [
            { name: "Light", entry_value: "light" },
            { name: "Light", entry_value: "bright" },
          ],
        }),
      ],
    });
    preconditions.hasEmptyRemote();
    const createBodies: unknown[] = [];
    server.use(
      http.post(
        `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/datasources`,
        async ({ request }) => {
          createBodies.push(await request.json());
          return HttpResponse.json({ datasource: {} });
        },
      ),
    );

    await schemaCommand.parseAsync(["node", "test", "push", "schema.ts", "--space", DEFAULT_SPACE]);

    expect(createBodies).toEqual([]);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining(
        "Datasource 'Colors' declares more than one dimension with the name 'Light'",
      ),
    );
  });

  // The Management API stores dimensions sharing a value when they are created
  // in the same request, so a space can already hold such duplicates.
  describe("with a remote datasource that holds duplicate dimensions", () => {
    const remoteDatasource = makeMockDatasource({
      name: "Themes",
      slug: "themes",
      dimensions: [
        { id: 20, name: "Day", entry_value: "light" },
        { id: 21, name: "Bright", entry_value: "light" },
      ],
    });
    const datasourceUrl = `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/datasources/${remoteDatasource.id}`;

    const pushThemes = async (dimensions: { name: string; entry_value: string }[]) => {
      preconditions.hasLocalSchema({
        components: [],
        datasources: [defineDatasource({ name: "Themes", slug: "themes", dimensions })],
      });
      preconditions.hasRemoteComponents([]);
      preconditions.hasRemoteFolders([]);
      preconditions.hasRemoteTags([]);
      preconditions.hasRemoteDatasources([remoteDatasource]);

      const updateBodies: unknown[] = [];
      server.use(
        http.patch(datasourceUrl, async ({ request }) => {
          updateBodies.push(await request.json());
          return HttpResponse.json({ datasource: remoteDatasource });
        }),
      );

      await schemaCommand.parseAsync([
        "node",
        "test",
        "push",
        "schema.ts",
        "--space",
        DEFAULT_SPACE,
      ]);
      return updateBodies;
    };

    it("should leave the datasource alone when the schema declares the same duplicates", async () => {
      const updateBodies = await pushThemes([
        { name: "Day", entry_value: "light" },
        { name: "Bright", entry_value: "light" },
      ]);

      expect(updateBodies).toEqual([]);
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("nothing to push"));
    });

    it.each([
      ["in the order the space returns them", ["Day", "Bright"]],
      ["in another order", ["Bright", "Day"]],
    ])("should add a dimension next to the duplicates declared %s", async (_, order) => {
      const updateBodies = await pushThemes([
        ...order.map((name) => ({ name, entry_value: "light" })),
        { name: "Night", entry_value: "dark" },
      ]);

      expect(updateBodies).toEqual([
        {
          datasource: expect.objectContaining({
            dimensions_attributes: expect.arrayContaining([
              { id: 20, name: "Day", entry_value: "light" },
              { id: 21, name: "Bright", entry_value: "light" },
              { name: "Night", entry_value: "dark" },
            ]),
          }),
        },
      ]);
    });

    it("should keep the duplicate the schema declares and remove the other", async () => {
      const updateBodies = await pushThemes([{ name: "Bright", entry_value: "light" }]);

      expect(updateBodies).toEqual([
        {
          datasource: expect.objectContaining({
            dimensions_attributes: [
              { id: 21, name: "Bright", entry_value: "light" },
              { id: 20, _destroy: true },
            ],
          }),
        },
      ]);
      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining("Dimension 'Day' of datasource 'Themes' will be deleted"),
      );
    });

    // The Management API re-checks both values of a changed dimension, so the
    // entry_value the renamed dimension keeps is still taken by the other one.
    it("should refuse renaming one duplicate while removing the other", async () => {
      const updateBodies = await pushThemes([{ name: "Morning", entry_value: "light" }]);

      expect(updateBodies).toEqual([]);
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining(
          "dimension 'Morning' (entry_value 'light') uses the entry_value 'light' still held by the existing dimension 'Day' (entry_value 'light')",
        ),
      );
    });
  });

  describe("optional block properties", () => {
    const optionalProperties = {
      image: "https://a.storyblok.com/f/12345/hero.png",
      preview_tmpl: "<div>{{ it.title }}</div>",
      content_type_asset_preview: "title",
    };

    it("should send the optional properties a block sets", async () => {
      const comp = {
        ...makeMockComponent({ name: "hero" }),
        ...optionalProperties,
        metadata: [{ app_slug: "figma_to_storyblok", frame_id: "1:2" }],
      };
      preconditions.hasLocalSchema({ components: [comp] as any, datasources: [] });
      preconditions.hasEmptyRemote();
      let componentBody: unknown;
      server.use(
        http.post(
          `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components`,
          async ({ request }) => {
            componentBody = ((await request.json()) as { component: unknown }).component;
            return HttpResponse.json({ component: { ...comp, id: getID() } });
          },
        ),
      );

      await schemaCommand.parseAsync([
        "node",
        "test",
        "push",
        "schema.ts",
        "--space",
        DEFAULT_SPACE,
      ]);

      expect(componentBody).toMatchObject(optionalProperties);
      expect(componentBody).not.toHaveProperty("metadata");
    });

    it("should leave optional properties a block omits untouched", async () => {
      const comp = makeMockComponent({ name: "hero" });
      preconditions.hasLocalSchema({ components: [comp] as any, datasources: [] });
      preconditions.hasRemoteComponents([{ ...comp, ...optionalProperties }]);
      preconditions.hasRemoteFolders([]);
      preconditions.hasRemoteDatasources([]);
      preconditions.hasRemoteTags([]);

      await schemaCommand.parseAsync([
        "node",
        "test",
        "push",
        "schema.ts",
        "--space",
        DEFAULT_SPACE,
      ]);

      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("nothing to push"));
    });

    it("should leave app-owned metadata untouched even when a block sets it", async () => {
      const comp = makeMockComponent({ name: "hero" });
      preconditions.hasLocalSchema({
        components: [{ ...comp, metadata: [{ app_slug: "local", frame_id: "9:9" }] }] as any,
        datasources: [],
      });
      const linkedToFigma = {
        ...comp,
        metadata: [{ app_slug: "figma_to_storyblok", frame_id: "1:2" }],
      };
      preconditions.hasRemoteComponents([linkedToFigma]);
      preconditions.hasRemoteFolders([]);
      preconditions.hasRemoteDatasources([]);
      preconditions.hasRemoteTags([]);

      await schemaCommand.parseAsync([
        "node",
        "test",
        "push",
        "schema.ts",
        "--space",
        DEFAULT_SPACE,
      ]);

      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("nothing to push"));
    });

    it("should clear optional properties a block sets to null", async () => {
      const comp = makeMockComponent({ name: "hero" });
      preconditions.hasLocalSchema({
        components: [{ ...comp, image: null }] as any,
        datasources: [],
      });
      preconditions.hasRemoteComponents([{ ...comp, ...optionalProperties }]);
      preconditions.hasRemoteFolders([]);
      preconditions.hasRemoteDatasources([]);
      preconditions.hasRemoteTags([]);
      let componentBody: unknown;
      server.use(
        http.put(
          `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components/:id`,
          async ({ request }) => {
            componentBody = ((await request.json()) as { component: unknown }).component;
            return HttpResponse.json({ component: comp });
          },
        ),
      );

      await schemaCommand.parseAsync([
        "node",
        "test",
        "push",
        "schema.ts",
        "--space",
        DEFAULT_SPACE,
      ]);

      expect(componentBody).toMatchObject({ image: null });
      expect(componentBody).not.toHaveProperty("preview_tmpl");
    });

    it("should report nothing to push once optional properties a block sets to null are cleared", async () => {
      const comp = makeMockComponent({ name: "hero" });
      preconditions.hasLocalSchema({
        components: [{ ...comp, image: null }] as any,
        datasources: [],
      });
      const cleared = { image: null };
      preconditions.hasRemoteComponents([{ ...comp, ...cleared }]);
      preconditions.hasRemoteFolders([]);
      preconditions.hasRemoteDatasources([]);
      preconditions.hasRemoteTags([]);

      await schemaCommand.parseAsync([
        "node",
        "test",
        "push",
        "schema.ts",
        "--space",
        DEFAULT_SPACE,
      ]);

      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("nothing to push"));
    });
  });

  describe("block tags", () => {
    function capturesComponentCreate(comp: MockComponent) {
      const bodies: { name: string; internal_tag_ids?: number[]; schema?: any }[] = [];
      server.use(
        http.post(
          `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components`,
          async ({ request }) => {
            const body = (await request.json()) as { component: (typeof bodies)[number] };
            bodies.push(body.component);
            return HttpResponse.json({ component: { ...comp, id: getID() } });
          },
        ),
      );
      return bodies;
    }

    it("should send the target space's id for a tag the space already has", async () => {
      const comp = makeMockComponent({ name: "hero" });
      preconditions.hasLocalSchema({
        components: [{ ...comp, tags: ["Marketing"] }] as any,
        datasources: [],
      });
      preconditions.hasRemoteComponents([]);
      preconditions.hasRemoteFolders([]);
      preconditions.hasRemoteDatasources([]);
      preconditions.hasRemoteTags([{ id: 555, name: "Marketing" }]);
      const bodies = capturesComponentCreate(comp);

      await schemaCommand.parseAsync([
        "node",
        "test",
        "push",
        "schema.ts",
        "--space",
        DEFAULT_SPACE,
      ]);

      expect(bodies[0]?.internal_tag_ids).toEqual([555]);
    });

    it("should create a tag the target space does not have and use its id", async () => {
      const comp = makeMockComponent({ name: "hero" });
      preconditions.hasLocalSchema({
        components: [{ ...comp, tags: ["Marketing"] }] as any,
        datasources: [],
      });
      preconditions.hasEmptyRemote();
      const created: { name: string; object_type: string }[] = [];
      server.use(
        http.post(
          `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/internal_tags`,
          async ({ request }) => {
            const body = (await request.json()) as { internal_tag: (typeof created)[number] };
            created.push(body.internal_tag);
            return HttpResponse.json({ internal_tag: { id: 777, ...body.internal_tag } });
          },
        ),
      );
      const bodies = capturesComponentCreate(comp);

      await schemaCommand.parseAsync([
        "node",
        "test",
        "push",
        "schema.ts",
        "--space",
        DEFAULT_SPACE,
      ]);

      expect(created).toEqual([{ name: "Marketing", object_type: "component" }]);
      expect(bodies[0]?.internal_tag_ids).toEqual([777]);
    });

    it("should resolve a field's tag restriction to target space ids", async () => {
      const comp = makeMockComponent({
        name: "hero",
        schema: {
          body: {
            type: "bloks",
            restrict_components: true,
            restrict_type: "tags",
            component_tag_whitelist: ["Marketing"],
          },
        },
      });
      preconditions.hasLocalSchema({ components: [comp] as any, datasources: [] });
      preconditions.hasRemoteComponents([]);
      preconditions.hasRemoteFolders([]);
      preconditions.hasRemoteDatasources([]);
      preconditions.hasRemoteTags([{ id: 555, name: "Marketing" }]);
      const bodies = capturesComponentCreate(comp);

      await schemaCommand.parseAsync([
        "node",
        "test",
        "push",
        "schema.ts",
        "--space",
        DEFAULT_SPACE,
      ]);

      expect(bodies[0]?.schema.body.component_tag_whitelist).toEqual([555]);
    });

    it("should report a block tagged the same as the remote block as unchanged", async () => {
      const comp = makeMockComponent({ name: "hero" });
      preconditions.hasLocalSchema({
        components: [{ ...comp, tags: ["Marketing"] }] as any,
        datasources: [],
      });
      preconditions.hasRemoteComponents([{ ...comp, internal_tag_ids: ["555"] } as any]);
      preconditions.hasRemoteFolders([]);
      preconditions.hasRemoteDatasources([]);
      preconditions.hasRemoteTags([{ id: 555, name: "Marketing" }]);

      await schemaCommand.parseAsync([
        "node",
        "test",
        "push",
        "schema.ts",
        "--space",
        DEFAULT_SPACE,
      ]);

      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("nothing to push"));
    });
  });

  it("should handle API errors gracefully", async () => {
    const comp = makeMockComponent({ name: "hero" });
    preconditions.hasLocalSchema({
      components: [comp] as any,
      datasources: [],
    });
    preconditions.failsToFetchRemote();

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--dry-run",
    ]);

    // handleError outputs to console.error
    expect(console.error).toHaveBeenCalled();
  });

  // Regression: two blocks sharing a name used to produce two `create` diffs for
  // the same name, both resolving to the first definition — the second was
  // dropped and the concurrent creates raced, aborting mid-push.
  it("should abort before any API call when two blocks share a name", async () => {
    await preconditions.hasDuplicateBlockNamesInEntryFile();

    await schemaCommand.parseAsync(["node", "test", "push", "schema.ts", "--space", DEFAULT_SPACE]);

    expect(process.exitCode).toBe(2);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('Duplicate schema definitions: block name "hero"'),
    );
    // No remote handlers are registered and msw runs with onUnhandledRequest:
    // 'error', so any request during this push would fail the test.
  });

  it("should warn when entry file has zero exports", async () => {
    preconditions.hasLocalSchema({
      components: [],
      datasources: [],
    });

    await schemaCommand.parseAsync(["node", "test", "push", "schema.ts", "--space", DEFAULT_SPACE]);

    // ui.warn outputs to console.warn; verify the zero-export warning was shown
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("No components, folders, or datasources"),
    );
  });

  it("pushes a folders-only schema instead of warning about no entities", async () => {
    preconditions.hasLocalSchema({
      components: [],
      datasources: [],
      folders: [{ name: "Layout", path: "layout", parentPath: null }],
    });
    preconditions.hasEmptyRemote();
    server.use(
      http.post(
        `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/component_groups`,
        async ({ request }) => {
          const body = (await request.json()) as { component_group: { name: string } };
          return HttpResponse.json({
            component_group: { id: 1, uuid: "u1", name: body.component_group.name },
          });
        },
      ),
    );

    await schemaCommand.parseAsync(["node", "test", "push", "schema.ts", "--space", DEFAULT_SPACE]);

    expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining("No components"));
    // The folder create diff was rendered (the gate no longer short-circuits).
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("1 to create"));
  });

  it("warns that deleting a stale folder will ungroup its remote components", async () => {
    const localHero = makeMockComponent({
      name: "hero",
      schema: { title: { type: "text", pos: 0 } },
    });
    const remoteHero = { ...localHero, component_group_uuid: "u-layout" };
    preconditions.hasLocalSchema({ components: [localHero] as any, datasources: [] });
    preconditions.hasRemoteComponents([remoteHero]);
    preconditions.hasRemoteFolders([{ id: 10, name: "Layout", uuid: "u-layout" }]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);
    server.use(
      http.delete(
        `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/component_groups/:id`,
        () => HttpResponse.json({}),
      ),
    );

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--delete",
    ]);

    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        "Folder 'layout' will be deleted; 1 component(s) inside will be ungrouped.",
      ),
    );
  });

  it("excludes stale (deleted) components from the ungroup count", async () => {
    // `keep` stays (declared locally, unmanaged), `gone` is stale and deleted.
    // Both live in the Layout group remotely; only `keep` is truly ungrouped.
    const keep = makeMockComponent({ name: "keep", schema: { title: { type: "text", pos: 0 } } });
    const keepRemote = { ...keep, component_group_uuid: "u-layout" };
    const goneRemote = { ...makeMockComponent({ name: "gone" }), component_group_uuid: "u-layout" };
    preconditions.hasLocalSchema({ components: [keep] as any, datasources: [] });
    preconditions.hasRemoteComponents([keepRemote, goneRemote]);
    preconditions.hasRemoteFolders([{ id: 10, name: "Layout", uuid: "u-layout" }]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);
    server.use(
      http.delete(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components/:id`, () =>
        HttpResponse.json({}),
      ),
      http.delete(
        `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/component_groups/:id`,
        () => HttpResponse.json({}),
      ),
    );

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--delete",
    ]);

    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        "Folder 'layout' will be deleted; 1 component(s) inside will be ungrouped.",
      ),
    );
    expect(console.warn).not.toHaveBeenCalledWith(
      expect.stringContaining("2 component(s) inside will be ungrouped"),
    );
  });

  it("should not save a changeset for stale entities without --delete", async () => {
    const localComp = makeMockComponent({
      name: "hero",
      schema: { title: { type: "text", pos: 0 } },
    });
    const staleComp = makeMockComponent({ name: "footer" });
    preconditions.hasLocalSchema({
      components: [localComp] as any,
      datasources: [],
    });
    preconditions.hasRemoteComponents([localComp, staleComp]);
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);

    await schemaCommand.parseAsync(["node", "test", "push", "schema.ts", "--space", DEFAULT_SPACE]);

    const files = Object.keys(vol.toJSON());
    expect(files.filter((f) => f.includes("schema/changesets/"))).toEqual([]);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("nothing to push"));
  });

  it("should generate migration file when field is renamed", async () => {
    const remoteComp = makeMockComponent({
      name: "hero",
      schema: {
        author_name: { type: "text", pos: 0 },
        title: { type: "text", pos: 1 },
      },
    });
    const localComp = makeMockComponent({
      name: "hero",
      schema: {
        author: { type: "text", pos: 0 },
        title: { type: "text", pos: 1 },
      },
    });
    preconditions.hasLocalSchema({
      components: [localComp] as any,
      datasources: [],
    });
    preconditions.hasRemoteComponents([remoteComp]);
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);
    preconditions.canUpdateComponents();
    preconditions.confirmsMigrations();

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--migration-format",
      "typed",
    ]);

    const migration = writtenFile(`migrations/${DEFAULT_SPACE}/20261016090503-update-hero.ts`);
    expect(migration).toContain("import type { Schema } from '../../../schema.js';");
    expect(migration).toContain("export default defineMigration<Schema, Before>({");
    expect(migration).toContain("title: 'Update hero: rename author_name to author',");
    expect(migration).toContain(
      "renameField({ block: 'hero', field: 'author_name', to: 'author' })",
    );
    expect(
      writtenFile(`migrations/${DEFAULT_SPACE}/20261016090503-update-hero.before.ts`),
    ).toContain("defineField('author_name'");
  });

  it("should title a typed migration after its changes, or its blocks when those are too long", async () => {
    const blocks = ["hero", "teaser", "card", "banner"];
    preconditions.hasLocalSchema({
      components: blocks.map((name) =>
        makeMockComponent({
          name,
          schema: {
            title: { type: "text", pos: 0, required: true },
            rating: { type: "number", pos: 1 },
          },
        }),
      ) as any,
      datasources: [],
    });
    preconditions.hasRemoteComponents(
      blocks.map((name) =>
        makeMockComponent({
          name,
          schema: {
            title: { type: "text", pos: 0 },
            rating: { type: "text", pos: 1 },
            legacy: { type: "asset", pos: 2 },
          },
        }),
      ),
    );
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);
    preconditions.canUpdateComponents();

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--migration-format",
      "typed",
      "--migrations",
    ]);

    expect(
      writtenFile(`migrations/${DEFAULT_SPACE}/20261016090503-update-banner-card-hero-teaser.ts`),
    ).toContain("title: 'Update banner, card, hero, and teaser',");
  });

  it("should title a typed migration of one block after its changes", async () => {
    preconditions.hasLocalSchema({
      components: [
        makeMockComponent({
          name: "hero",
          schema: {
            title: { type: "text", pos: 0, required: true },
            rating: { type: "number", pos: 1 },
          },
        }),
      ] as any,
      datasources: [],
    });
    preconditions.hasRemoteComponents([
      makeMockComponent({
        name: "hero",
        schema: {
          title: { type: "text", pos: 0 },
          rating: { type: "text", pos: 1 },
          legacy: { type: "asset", pos: 2 },
        },
      }),
    ]);
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);
    preconditions.canUpdateComponents();

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--migration-format",
      "typed",
      "--migrations",
    ]);

    expect(writtenFile(`migrations/${DEFAULT_SPACE}/20261016090503-update-hero.ts`)).toContain(
      "title: 'Update hero: remove legacy, convert rating to number, require title',",
    );
  });

  it("should generate an alterField for option values the schema removed", async () => {
    const options = (...values: string[]) => values.map((value) => ({ name: value, value }));
    const remoteComp = makeMockComponent({
      name: "hero",
      schema: {
        size: { type: "option", pos: 0, options: options(" ", "normal", "large") },
        tags: { type: "options", pos: 1, options: options("new", "old") },
        source: { type: "option", pos: 2, source: "internal", datasource_slug: "sizes" },
      },
    });
    const localComp = makeMockComponent({
      name: "hero",
      schema: {
        size: { type: "option", pos: 0, options: options("normal", "large", "huge") },
        tags: { type: "options", pos: 1, options: options("new") },
        source: { type: "option", pos: 2, source: "internal", datasource_slug: "other" },
      },
    });
    preconditions.hasLocalSchema({ components: [localComp] as any, datasources: [] });
    preconditions.hasRemoteComponents([remoteComp]);
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);
    preconditions.canUpdateComponents();

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--migration-format",
      "typed",
      "--migrations",
    ]);

    const migration = writtenFile(`migrations/${DEFAULT_SPACE}/20261016090503-update-hero.ts`);
    expect(migration).toContain("alterField({ block: 'hero', field: 'size' }, (value) => {");
    expect(migration).toContain("if (value === ' ') {");
    expect(migration).toContain(
      "if (Array.isArray(value) && value.some((item) => item === 'old')) {",
    );
    expect(migration).not.toContain("field: 'source'");
    expect(
      writtenFile(`migrations/${DEFAULT_SPACE}/20261016090503-update-hero.before.ts`),
    ).toContain("value: ' '");
  });

  describe("when a renamed option field no longer offers some values", () => {
    const options = (...values: string[]) => values.map((value) => ({ name: value, value }));

    beforeEach(() => {
      const remoteComp = makeMockComponent({
        name: "hero",
        schema: { cta_style: { type: "option", pos: 0, options: options("primary", "legacy") } },
      });
      preconditions.hasLocalSchema({
        components: [
          {
            ...remoteComp,
            schema: { button_style: { type: "option", pos: 0, options: options("primary") } },
          },
        ] as any,
        datasources: [],
      });
      preconditions.hasRemoteComponents([remoteComp]);
      preconditions.hasRemoteFolders([]);
      preconditions.hasRemoteDatasources([]);
      preconditions.hasRemoteTags([]);
      preconditions.canUpdateComponents();
    });
    const push = (...args: string[]) =>
      schemaCommand.parseAsync([
        "node",
        "test",
        "push",
        "schema.ts",
        "--space",
        DEFAULT_SPACE,
        ...args,
      ]);

    it("should map the removed values under the new name in a typed migration", async () => {
      await push("--migration-format", "typed", "--migrations");

      const migration = writtenFile("20261016090503-update-hero.ts");
      expect(migration).toContain(
        "renameField({ block: 'hero', field: 'cta_style', to: 'button_style' })",
      );
      expect(migration).toContain("alterField({ block: 'hero', field: 'button_style' }");
      expect(migration).toContain("if (value === 'legacy') {");
    });

    it("should map the removed values under the new name in a .js migration", async () => {
      await push("--migrations");

      const [file] = migrationFiles();
      expect(writtenFile(file)).toContain("Options no longer offered by button_style: 'legacy'");
    });

    it("should not map the values of a new field when the rename is declined", async () => {
      vi.mocked(confirm).mockResolvedValueOnce(true).mockResolvedValueOnce(false);

      await push("--migration-format", "typed");

      const migration = writtenFile("20261016090503-update-hero.ts");
      expect(migration).toContain("removeField({ block: 'hero', field: 'cta_style' }");
      expect(migration).not.toContain("alterField");
    });
  });

  describe("when a block is renamed", () => {
    const banner = () =>
      makeMockComponent({
        name: "banner",
        is_root: true,
        schema: { headline: { type: "text", pos: 0 }, body: { type: "textarea", pos: 1 } },
      });
    const hero = () =>
      makeMockComponent({
        name: "hero",
        is_root: true,
        schema: { title: { type: "text", pos: 0 }, body: { type: "textarea", pos: 1 } },
      });
    /**
     * Records block writes. With `usage`, the stories by the blocks they
     * contain, a rename with `update_content` moves the stories using the old
     * name to the new one, after `pollsUntilRenamed` story counts when the
     * space renames them in the background, `renamedPerPoll` at a time until
     * then. The space refuses every update while it renames a block in the
     * background, and the first `busyUpdates` updates, as it does while it
     * renames another block.
     */
    const componentWrites = (
      remote: MockComponent[] = [],
      usage?: Record<string, number>,
      { pollsUntilRenamed = 0, renamedPerPoll = 0, busyUpdates = 0, failing = [] as number[] } = {},
    ) => {
      const writes: { method: string; id?: string; name?: string; updateContent?: boolean }[] = [];
      let pollsLeft = 0;
      let busyLeft = busyUpdates;
      let pendingRename: { from: string; to: string } | undefined;
      const record =
        (method: string) =>
        async ({ request, params }: { request: Request; params: Record<string, unknown> }) => {
          const renaming = usage !== undefined && pendingRename !== undefined;
          if (method === "PUT" && (renaming || busyLeft > 0)) {
            if (!renaming) busyLeft--;
            return HttpResponse.json(
              {
                error:
                  "A job to rename the component or it's attribute is running in the background. Please wait until it is finished.",
              },
              { status: 422 },
            );
          }
          if (failing.includes(Number(params.id))) {
            return HttpResponse.json({ error: "Server error" }, { status: 500 });
          }
          const body = method === "DELETE" ? undefined : await request.json();
          const name = (body as { component?: { name?: string } } | undefined)?.component?.name;
          const updateContent = new URL(request.url).searchParams.get("update_content") === "true";
          writes.push({
            method,
            id: params.id === undefined ? undefined : String(params.id),
            name,
            ...(updateContent && { updateContent }),
          });
          const from = remote.find((c) => String(c.id) === params.id)?.name;
          if (updateContent && from && name && from !== name) {
            pendingRename = { from, to: name };
            pollsLeft = pollsUntilRenamed;
          }
          return HttpResponse.json({ component: { id: getID(), name } });
        };
      const url = `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components`;
      server.use(
        http.post(url, record("POST")),
        http.put(`${url}/:id`, record("PUT")),
        http.delete(`${url}/:id`, record("DELETE")),
      );
      if (!usage) return writes;
      server.use(
        http.get(`https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/stories`, ({ request }) => {
          if (pendingRename) {
            const { from, to } = pendingRename;
            const moved = pollsLeft-- <= 0 ? (usage[from] ?? 0) : renamedPerPoll;
            usage[to] = (usage[to] ?? 0) + moved;
            usage[from] = (usage[from] ?? 0) - moved;
            if (usage[from] === 0) pendingRename = undefined;
          }
          const block = new URL(request.url).searchParams.get("contain_component") ?? "";
          return HttpResponse.json(
            { stories: [] },
            { headers: { Total: String(usage[block] ?? 0) } },
          );
        }),
      );
      return writes;
    };
    const push = (...args: string[]) =>
      schemaCommand.parseAsync([
        "node",
        "test",
        "push",
        "schema.ts",
        "--space",
        DEFAULT_SPACE,
        ...args,
      ]);

    beforeEach(() => {
      preconditions.hasRemoteFolders([]);
      preconditions.hasRemoteDatasources([]);
      preconditions.hasRemoteTags([]);
    });

    it("should rename the block in place and in its stories when the rename is confirmed", async () => {
      const remoteBanner = banner();
      preconditions.hasLocalSchema({ components: [hero()] as any, datasources: [] });
      preconditions.hasRemoteComponents([remoteBanner]);
      const writes = componentWrites([remoteBanner], { banner: 3 });
      vi.mocked(confirm).mockResolvedValue(true);

      await push("--migration-format", "typed", "--delete");

      expect(confirm).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringContaining("Rename block banner → hero (3 stories)?"),
          default: false,
        }),
        expect.anything(),
      );
      expect(writes).toEqual([
        { method: "PUT", id: String(remoteBanner.id), name: "hero", updateContent: true },
      ]);
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining(
          "Renamed banner → hero in the space, along with the stories and folders that use it.",
        ),
      );
    });

    it("should address the renamed block by its new name in the typed migration", async () => {
      const remoteBanner = banner();
      preconditions.hasLocalSchema({ components: [hero()] as any, datasources: [] });
      preconditions.hasRemoteComponents([remoteBanner]);
      componentWrites([remoteBanner], { banner: 3 });
      vi.mocked(confirm).mockResolvedValue(true);

      await push("--migration-format", "typed");

      const migration = writtenFile("20261016090503-update-hero.ts");
      expect(migration).toContain("title: 'Update hero: rename headline to title',");
      expect(migration).toContain("renameField({ block: 'hero', field: 'headline', to: 'title' })");
      expect(migration).not.toContain("renameBlock");
      const before = writtenFile("20261016090503-update-hero.before.ts");
      expect(before).toContain("name: 'hero'");
      expect(before).toContain("defineField('headline'");
    });

    it("should write the .js migration of a renamed block under its new name", async () => {
      const remoteBanner = banner();
      preconditions.hasLocalSchema({ components: [hero()] as any, datasources: [] });
      preconditions.hasRemoteComponents([remoteBanner]);
      componentWrites([remoteBanner], { banner: 3 });
      vi.mocked(confirm).mockResolvedValue(true);

      await push("--migrations");

      const files = migrationFiles();
      expect(files).toEqual([expect.stringMatching(/\/hero\.[^/]+\.js$/)]);
      expect(writtenFile(files[0])).not.toContain("block.component");
    });

    it("should rename a block whose fields didn't change", async () => {
      const remoteBanner = banner();
      preconditions.hasLocalSchema({
        components: [{ ...banner(), name: "hero" }] as any,
        datasources: [],
      });
      preconditions.hasRemoteComponents([remoteBanner]);
      const writes = componentWrites([remoteBanner], { banner: 3 });
      vi.mocked(confirm).mockResolvedValue(true);

      await push("--migration-format", "typed");

      expect(writes).toEqual([
        { method: "PUT", id: String(remoteBanner.id), name: "hero", updateContent: true },
      ]);
      expect(migrationFiles()).toEqual([]);
    });

    it("should wait until the space renamed the block in its stories in the background", async () => {
      const remoteBanner = banner();
      preconditions.hasLocalSchema({ components: [hero()] as any, datasources: [] });
      preconditions.hasRemoteComponents([remoteBanner]);
      const usage = { banner: 300 };
      componentWrites([remoteBanner], usage, { pollsUntilRenamed: 3 });
      vi.mocked(confirm).mockResolvedValue(true);

      await push("--no-migrations");

      expect(usage).toEqual({ banner: 0, hero: 300 });
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining("Waiting for the space to rename banner → hero in 300 stories..."),
      );
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("Schema pushed to space"));
    });

    it("should update the other blocks before it renames one, and rename one block at a time", async () => {
      const remoteBanner = banner();
      const remoteCard = makeMockComponent({
        name: "card",
        schema: { label: { type: "text", pos: 0 }, image: { type: "asset", pos: 1 } },
      });
      const remoteTeaser = makeMockComponent({ name: "teaser", schema: { a: { type: "text" } } });
      preconditions.hasLocalSchema({
        components: [
          hero(),
          { ...remoteCard, name: "tile" },
          { ...remoteTeaser, schema: { b: { type: "text" } } },
        ] as any,
        datasources: [],
      });
      const remote = [remoteBanner, remoteCard, remoteTeaser];
      preconditions.hasRemoteComponents(remote);
      const writes = componentWrites(remote, { banner: 300, card: 300 }, { pollsUntilRenamed: 2 });
      vi.mocked(confirm).mockResolvedValue(true);

      await push("--no-migrations");

      expect(writes).toEqual([
        { method: "PUT", id: String(remoteTeaser.id), name: "teaser" },
        { method: "PUT", id: String(remoteBanner.id), name: "hero", updateContent: true },
        { method: "PUT", id: String(remoteCard.id), name: "tile", updateContent: true },
      ]);
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("Schema pushed to space"));
    });

    it("should retry a rename while the space renames another block in the background", async () => {
      const remoteBanner = banner();
      preconditions.hasLocalSchema({ components: [hero()] as any, datasources: [] });
      preconditions.hasRemoteComponents([remoteBanner]);
      const writes = componentWrites([remoteBanner], { banner: 3 }, { busyUpdates: 2 });
      vi.mocked(confirm).mockResolvedValue(true);

      await push("--no-migrations");

      expect(writes).toEqual([
        { method: "PUT", id: String(remoteBanner.id), name: "hero", updateContent: true },
      ]);
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("Schema pushed to space"));
    });

    /**
     * The rename request gets no answer before the client gives up on it, and
     * the space then holds the block as `name`.
     */
    const renameTimesOut = (block: MockComponent, name: string) => {
      const url = `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components/:id`;
      server.use(
        http.put(url, () => new Promise<never>(() => {})),
        http.get(url, () => HttpResponse.json({ component: { ...block, name } })),
      );
    };
    /** Runs a push while the client's request timeout runs out on fake timers. */
    const pushUntilTimeout = async (...args: string[]) => {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      let done = false;
      const pushing = push(...args).finally(() => {
        done = true;
      });
      while (!done) await vi.advanceTimersByTimeAsync(5_000);
      await pushing;
    };

    it("should go on with a rename the space applied although the request timed out", async () => {
      const remoteBanner = banner();
      preconditions.hasLocalSchema({ components: [hero()] as any, datasources: [] });
      preconditions.hasRemoteComponents([remoteBanner]);
      componentWrites([remoteBanner], { banner: 0 });
      renameTimesOut(remoteBanner, "hero");
      vi.mocked(confirm).mockResolvedValue(true);

      await pushUntilTimeout("--no-migrations");

      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining(
          "Renamed banner → hero in the space, along with the stories and folders that use it.",
        ),
      );
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("Schema pushed to space"));
    });

    it("should fail and say the rename timed out when the space didn't apply it", async () => {
      const remoteBanner = banner();
      preconditions.hasLocalSchema({ components: [hero()] as any, datasources: [] });
      preconditions.hasRemoteComponents([remoteBanner]);
      componentWrites([remoteBanner], { banner: 3 });
      renameTimesOut(remoteBanner, "banner");
      vi.mocked(confirm).mockResolvedValue(true);

      await pushUntilTimeout("--no-migrations");

      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining(
          "The request to rename banner to hero timed out or lost its connection, and the space still holds the block as banner. Run schema push again.",
        ),
      );
      expect(console.error).not.toHaveBeenCalledWith(
        expect.stringContaining("Schema pushed to space"),
      );
    });

    it("should fail when the space doesn't finish renaming the block in its stories in time", async () => {
      const remoteBanner = banner();
      const remoteTeaser = makeMockComponent({ name: "teaser", schema: { a: { type: "text" } } });
      preconditions.hasLocalSchema({ components: [hero()] as any, datasources: [] });
      preconditions.hasRemoteComponents([remoteBanner, remoteTeaser]);
      const writes = componentWrites(
        [remoteBanner, remoteTeaser],
        { banner: 100_000 },
        { pollsUntilRenamed: Number.POSITIVE_INFINITY, renamedPerPoll: 1 },
      );
      vi.mocked(confirm).mockResolvedValue(true);
      const startedAt = Date.now();

      await push("--no-migrations", "--delete", "--force");

      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(RENAME_TIMEOUT_MS);
      expect(writes).toEqual([
        { method: "PUT", id: String(remoteBanner.id), name: "hero", updateContent: true },
      ]);
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining(
          `The space is still renaming banner to hero in the stories that use it. Wait until it finishes, then run schema push again to push the rest of the schema before you run content migrations. If stories still use banner once it stops, rename the block there with a content migration that holds renameBlock({ block: 'banner', to: 'hero' }), written without a .before.ts snapshot (storyblok migrations generate hero --format typed --schema schema.ts --no-snapshot --space ${DEFAULT_SPACE}), and run it with storyblok migrations run --space ${DEFAULT_SPACE}. Its dry run (--dry-run) shows how many stories still use banner.`,
        ),
      );
    });

    it("should go on with the push and point to a renameBlock migration when the space stops renaming the stories", async () => {
      const remoteBanner = banner();
      const remoteTeaser = makeMockComponent({ name: "teaser", schema: { a: { type: "text" } } });
      preconditions.hasLocalSchema({ components: [hero()] as any, datasources: [] });
      preconditions.hasRemoteComponents([remoteBanner, remoteTeaser]);
      const writes = componentWrites(
        [remoteBanner, remoteTeaser],
        { banner: 300 },
        { pollsUntilRenamed: Number.POSITIVE_INFINITY, renamedPerPoll: 0 },
      );
      vi.mocked(confirm).mockResolvedValue(true);
      const startedAt = Date.now();

      await push("--no-migrations", "--delete", "--force");

      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(RENAME_STALL_MS);
      expect(Date.now() - startedAt).toBeLessThan(RENAME_TIMEOUT_MS);
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining(
          "Renamed banner → hero in the space, but not yet in every story that uses it.",
        ),
      );
      expect(console.error).not.toHaveBeenCalledWith(
        expect.stringContaining("along with the stories and folders"),
      );
      expect(writes).toEqual([
        { method: "PUT", id: String(remoteBanner.id), name: "hero", updateContent: true },
        { method: "DELETE", id: String(remoteTeaser.id), name: undefined },
      ]);
      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining(
          `300 stories still use banner: the space stopped renaming the block to hero in them. Rename it there with a content migration that holds renameBlock({ block: 'banner', to: 'hero' }), written without a .before.ts snapshot (storyblok migrations generate hero --format typed --schema schema.ts --no-snapshot --space ${DEFAULT_SPACE}), then run it with storyblok migrations run --space ${DEFAULT_SPACE}.`,
        ),
      );
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("Schema pushed to space"));
    });

    it("should point to a renameBlock migration for the selected path when the space stops renaming the stories and a later step of the push fails", async () => {
      const remoteBanner = banner();
      const remoteTeaser = makeMockComponent({ name: "teaser", schema: { a: { type: "text" } } });
      preconditions.hasLocalSchema({ components: [hero()] as any, datasources: [] });
      preconditions.hasRemoteComponents([remoteBanner, remoteTeaser]);
      componentWrites(
        [remoteBanner, remoteTeaser],
        { banner: 300 },
        {
          pollsUntilRenamed: Number.POSITIVE_INFINITY,
          renamedPerPoll: 0,
          failing: [remoteTeaser.id],
        },
      );
      vi.mocked(confirm).mockResolvedValue(true);
      getProgram().setOptionValueWithSource("path", "my project", "cli");

      await push("--no-migrations", "--delete", "--force");

      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining(
          `300 stories still use banner: the space stopped renaming the block to hero in them. Rename it there with a content migration that holds renameBlock({ block: 'banner', to: 'hero' }), written without a .before.ts snapshot (storyblok migrations generate hero --format typed --schema schema.ts --no-snapshot --space ${DEFAULT_SPACE} --path 'my project'), then run it with storyblok migrations run --space ${DEFAULT_SPACE} --path 'my project'.`,
        ),
      );
      expect(console.error).not.toHaveBeenCalledWith(
        expect.stringContaining("Schema pushed to space"),
      );
    });

    it("should retry a block update while the space renames a block in the background", async () => {
      const remoteTeaser = makeMockComponent({ name: "teaser", schema: { a: { type: "text" } } });
      preconditions.hasLocalSchema({
        components: [{ ...remoteTeaser, schema: { b: { type: "text" } } }] as any,
        datasources: [],
      });
      preconditions.hasRemoteComponents([remoteTeaser]);
      const writes = componentWrites([remoteTeaser], undefined, { busyUpdates: 2 });

      await push("--no-migrations");

      expect(writes).toEqual([{ method: "PUT", id: String(remoteTeaser.id), name: "teaser" }]);
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("Schema pushed to space"));
    });

    it("should not rename the block when the rest of the push fails", async () => {
      const remoteBanner = banner();
      const remoteTeaser = makeMockComponent({ name: "teaser", schema: { a: { type: "text" } } });
      preconditions.hasLocalSchema({
        components: [hero(), { ...remoteTeaser, schema: { b: { type: "text" } } }] as any,
        datasources: [],
      });
      preconditions.hasRemoteComponents([remoteBanner, remoteTeaser]);
      const writes = componentWrites(
        [remoteBanner, remoteTeaser],
        { banner: 3 },
        {
          failing: [remoteTeaser.id],
        },
      );
      vi.mocked(confirm).mockResolvedValue(true);

      await push("--no-migrations");

      expect(writes).toEqual([]);
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining("Failed to update component teaser"),
      );
    });

    it("should refuse to delete a block stories still use when the rename is declined", async () => {
      preconditions.hasLocalSchema({ components: [hero()] as any, datasources: [] });
      preconditions.hasRemoteComponents([banner()]);
      preconditions.hasStories({ banner: 3 });
      const writes = componentWrites();
      vi.mocked(confirm).mockResolvedValue(false);

      await push("--no-migrations", "--delete");

      expect(writes).toEqual([]);
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining(
          "Stories still use this block, which --delete would delete: banner (3 stories). Rename it with --rename-block banner:hero, migrate the block's stories first, or pass --force to delete it anyway.",
        ),
      );
    });

    it("should refuse to delete a block a story started using while the rename prompt was open", async () => {
      preconditions.hasLocalSchema({ components: [hero()] as any, datasources: [] });
      preconditions.hasRemoteComponents([banner()]);
      const usage = { banner: 0 };
      preconditions.hasStories(usage);
      const writes = componentWrites();
      vi.mocked(confirm).mockImplementation(() => {
        usage.banner = 1;
        return Object.assign(Promise.resolve(false), { cancel: () => {} });
      });

      await push("--no-migrations", "--delete");

      expect(writes).toEqual([]);
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining(
          "Stories still use this block, which --delete would delete: banner (1 story).",
        ),
      );
    });

    it("should point to --rename-block when --delete refuses a block --no-renames kept from a rename", async () => {
      preconditions.hasLocalSchema({ components: [hero()] as any, datasources: [] });
      preconditions.hasRemoteComponents([banner()]);
      preconditions.hasStories({ banner: 3 });
      const writes = componentWrites();

      await push("--no-migrations", "--delete", "--no-renames");

      expect(confirm).not.toHaveBeenCalled();
      expect(writes).toEqual([]);
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining("Rename it with --rename-block banner:hero,"),
      );
    });

    it("should name the stories a dry run with --delete would refuse to delete", async () => {
      const page = makeMockComponent({ name: "page" });
      preconditions.hasLocalSchema({ components: [page] as any, datasources: [] });
      preconditions.hasRemoteComponents([page, banner()]);
      preconditions.hasStories({ banner: 3 });
      componentWrites();

      await push("--no-migrations", "--delete", "--dry-run");

      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining(
          "Stories still use this block, which --delete would delete: banner (3 stories). Migrate the block's stories first, or pass --force to delete it anyway. Without --dry-run, schema push stops here unless you pass --force.",
        ),
      );
      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining("Component 'banner' (3 stories) will be deleted."),
      );
    });

    it("should refuse to delete blocks stories still use without offering a rename", async () => {
      const page = makeMockComponent({ name: "page" });
      preconditions.hasLocalSchema({ components: [page] as any, datasources: [] });
      preconditions.hasRemoteComponents([page, banner(), { ...banner(), name: "promo" }]);
      preconditions.hasStories({ banner: 3, promo: 1 });
      const writes = componentWrites();

      await push("--no-migrations", "--delete");

      expect(confirm).not.toHaveBeenCalled();
      expect(writes).toEqual([]);
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining(
          "Stories still use these blocks, which --delete would delete: banner (3 stories), promo (1 story). Migrate the blocks' stories first, or pass --force to delete them anyway.",
        ),
      );
    });

    it("should delete a block stories still use with --force and warn about folders naming it", async () => {
      const remoteBanner = banner();
      preconditions.hasLocalSchema({ components: [hero()] as any, datasources: [] });
      preconditions.hasRemoteComponents([remoteBanner]);
      const folderUpdates = preconditions.hasStories({ banner: 3 }, [
        { id: 7, full_slug: "banners", default_root: "banner", content_types: ["banner"] },
      ]);
      const writes = componentWrites();
      vi.mocked(confirm).mockResolvedValue(false);

      await push("--no-migrations", "--delete", "--force");

      expect(writes).toEqual([
        { method: "POST", id: undefined, name: "hero" },
        { method: "DELETE", id: String(remoteBanner.id), name: undefined },
      ]);
      expect(folderUpdates).toEqual([]);
      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining(
          "Deleting banner removes it from the content types of 1 folder: banners. A folder left without content types accepts every content type.",
        ),
      );
    });

    it("should not check folders for a deleted nestable block", async () => {
      const remoteCard = makeMockComponent({ name: "card", is_root: false });
      preconditions.hasLocalSchema({ components: [hero()] as any, datasources: [] });
      preconditions.hasRemoteComponents([remoteCard]);
      preconditions.hasStories({}, [
        { id: 7, full_slug: "cards", default_root: "card", content_types: ["card"] },
      ]);
      componentWrites();
      vi.mocked(confirm).mockResolvedValue(false);

      await push("--no-migrations", "--delete");

      expect(console.warn).not.toHaveBeenCalledWith(
        expect.stringContaining("from the content types of"),
      );
    });

    it.each([403, 500])(
      "should refuse to delete a block when its stories can't be counted (%i)",
      async (status) => {
        const page = makeMockComponent({ name: "page" });
        preconditions.hasLocalSchema({ components: [page] as any, datasources: [] });
        preconditions.hasRemoteComponents([page, banner()]);
        preconditions.failsToCountStories(status);
        const writes = componentWrites();

        await push("--no-migrations", "--delete");

        expect(writes).toEqual([]);
        expect(console.error).toHaveBeenCalledWith(
          expect.stringContaining(
            `Could not check whether stories use banner, which --delete would delete (HTTP ${status}: `,
          ),
        );
        expect(console.error).toHaveBeenCalledWith(
          expect.stringContaining("Pass --force to delete it without checking."),
        );
      },
    );

    it("should delete a block without counting its stories with --force", async () => {
      const remoteBanner = banner();
      const page = makeMockComponent({ name: "page" });
      preconditions.hasLocalSchema({ components: [page] as any, datasources: [] });
      preconditions.hasRemoteComponents([page, remoteBanner]);
      preconditions.failsToCountStories(500);
      const writes = componentWrites();

      await push("--no-migrations", "--delete", "--force");

      expect(writes).toEqual([{ method: "DELETE", id: String(remoteBanner.id), name: undefined }]);
    });

    it("should name the possible rename on a dry run without asking", async () => {
      preconditions.hasLocalSchema({ components: [hero()] as any, datasources: [] });
      preconditions.hasRemoteComponents([banner()]);
      preconditions.hasStories({ banner: 3 });

      await push("--dry-run", "--delete");

      expect(confirm).not.toHaveBeenCalled();
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("hero (update)"));
      const questions = dryRunQuestions();
      expect(questions).toContain("Rename block banner → hero (3 stories)?");
      expect(questions).toContain("Rename field hero.headline → title?");
      expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining("Stories still use"));
    });

    it("should not pair blocks that share too few fields", async () => {
      preconditions.hasLocalSchema({
        components: [
          makeMockComponent({
            name: "hero",
            is_root: true,
            schema: { cta: { type: "text", pos: 0 } },
          }),
        ] as any,
        datasources: [],
      });
      preconditions.hasRemoteComponents([banner()]);
      componentWrites();

      await push("--no-migrations");

      expect(confirm).not.toHaveBeenCalled();
    });

    it("should not pair a block with a larger one that holds its few fields among many others", async () => {
      const extraFields = Object.fromEntries(
        Array.from({ length: 10 }, (_, index) => [
          `field_${index}`,
          { type: "text", pos: index + 1 },
        ]),
      );
      preconditions.hasLocalSchema({
        components: [
          makeMockComponent({
            name: "hero",
            schema: { headline: { type: "text", pos: 0 }, ...extraFields },
          }),
        ] as any,
        datasources: [],
      });
      preconditions.hasRemoteComponents([
        makeMockComponent({ name: "teaser", schema: { headline: { type: "text", pos: 0 } } }),
      ]);
      componentWrites();

      await push("--no-migrations");

      expect(confirm).not.toHaveBeenCalled();
    });

    it("should rename a detected block in the space without asking with --yes", async () => {
      const remoteBanner = banner();
      preconditions.hasLocalSchema({ components: [hero()] as any, datasources: [] });
      preconditions.hasRemoteComponents([remoteBanner]);
      const writes = componentWrites([remoteBanner], { banner: 3 });

      await push("--no-migrations", "--yes");

      expect(confirm).not.toHaveBeenCalled();
      expect(writes).toEqual([
        { method: "PUT", id: String(remoteBanner.id), name: "hero", updateContent: true },
      ]);
    });

    it("should show the diff before it asks about a block rename", async () => {
      preconditions.hasLocalSchema({ components: [hero()] as any, datasources: [] });
      preconditions.hasRemoteComponents([banner()]);
      componentWrites([banner()], { banner: 3 });
      vi.mocked(confirm).mockResolvedValue(true);

      await push("--no-migrations");

      const diffIndex = vi
        .mocked(console.error)
        .mock.calls.findIndex(([text]) => String(text).includes("hero (update)"));
      const diffOrder = vi.mocked(console.error).mock.invocationCallOrder[diffIndex];
      expect(diffIndex).toBeGreaterThanOrEqual(0);
      expect(diffOrder).toBeLessThan(vi.mocked(confirm).mock.invocationCallOrder[0]);
    });

    it("should show the diff again without a block rename that was declined", async () => {
      preconditions.hasLocalSchema({ components: [hero()] as any, datasources: [] });
      preconditions.hasRemoteComponents([banner()]);
      const writes = componentWrites([banner()], { banner: 3 });
      vi.mocked(confirm).mockResolvedValue(false);

      await push("--no-migrations");

      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining("Without the block renames you declined:"),
      );
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("+ hero (create)"));
      expect(writes).toEqual([{ method: "POST", id: undefined, name: "hero" }]);
    });

    it("should generate the migration of a block declared with --rename-block without asking", async () => {
      preconditions.hasLocalSchema({ components: [hero()] as any, datasources: [] });
      preconditions.hasRemoteComponents([banner()]);
      componentWrites([banner()], { banner: 3 });
      vi.mocked(confirm).mockResolvedValue(true);

      await push("--migration-format", "typed", "--rename-block", "banner:hero");

      expect(confirm).not.toHaveBeenCalledWith(
        expect.objectContaining({ message: "Generate migration files for breaking changes?" }),
        expect.anything(),
      );
      expect(writtenFile("20261016090503-update-hero.ts")).toContain(
        "renameField({ block: 'hero', field: 'headline', to: 'title' })",
      );
    });

    it("should pair a removed block with a new one when a declared rename takes the block it fits best", async () => {
      const remoteTeaser = makeMockComponent({
        name: "teaser",
        schema: { title: { type: "text", pos: 0 }, image: { type: "asset", pos: 1 } },
      });
      const remoteWidget = makeMockComponent({
        name: "widget",
        schema: { label: { type: "text", pos: 0 } },
      });
      preconditions.hasLocalSchema({
        components: [
          makeMockComponent({
            name: "hero",
            schema: {
              title: { type: "text", pos: 0 },
              image: { type: "asset", pos: 1 },
              cta: { type: "text", pos: 2 },
            },
          }),
          makeMockComponent({
            name: "promo",
            schema: {
              title: { type: "text", pos: 0 },
              image: { type: "asset", pos: 1 },
              link: { type: "text", pos: 2 },
              kicker: { type: "text", pos: 3 },
            },
          }),
        ] as any,
        datasources: [],
      });
      preconditions.hasRemoteComponents([remoteTeaser, remoteWidget]);
      const writes = componentWrites([remoteTeaser, remoteWidget], { teaser: 2, widget: 1 });

      await push("--no-migrations", "--yes", "--rename-block", "widget:hero");

      expect(writes).toEqual(
        expect.arrayContaining([
          { method: "PUT", id: String(remoteWidget.id), name: "hero", updateContent: true },
          { method: "PUT", id: String(remoteTeaser.id), name: "promo", updateContent: true },
        ]),
      );
      expect(writes).toHaveLength(2);
    });

    it("should rename a declared block and field without asking under --yes --no-renames", async () => {
      const remoteBanner = banner();
      preconditions.hasLocalSchema({ components: [hero()] as any, datasources: [] });
      preconditions.hasRemoteComponents([remoteBanner]);
      const writes = componentWrites([remoteBanner], { banner: 3 });

      await push(
        "--migration-format",
        "typed",
        "--yes",
        "--no-renames",
        "--rename-block",
        "banner:hero",
        "--rename",
        "hero.headline:title",
      );

      expect(confirm).not.toHaveBeenCalled();
      expect(writes).toEqual([
        { method: "PUT", id: String(remoteBanner.id), name: "hero", updateContent: true },
      ]);
      expect(writtenFile("20261016090503-update-hero.ts")).toContain(
        "renameField({ block: 'hero', field: 'headline', to: 'title' })",
      );
    });

    it("should default the block rename prompt to creating a new block", async () => {
      const remoteBanner = banner();
      preconditions.hasLocalSchema({ components: [hero()] as any, datasources: [] });
      preconditions.hasRemoteComponents([remoteBanner]);
      componentWrites([remoteBanner], { banner: 3 });
      vi.mocked(confirm).mockResolvedValue(false);

      await push("--no-migrations");

      expect(confirm).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringContaining("Rename block banner → hero (3 stories)?"),
          default: false,
        }),
        expect.anything(),
      );
    });
  });

  describe("without a terminal", () => {
    const quote = (schema: Record<string, Record<string, unknown>>) =>
      makeMockComponent({ name: "quote", schema });
    const fullName = { full_name: { type: "text", pos: 0 }, role: { type: "text", pos: 1 } };
    const split = {
      given_name: { type: "text", pos: 0 },
      family_name: { type: "text", pos: 1 },
      role: { type: "text", pos: 2 },
    };
    const push = (...args: string[]) =>
      schemaCommand.parseAsync([
        "node",
        "test",
        "push",
        "schema.ts",
        "--space",
        DEFAULT_SPACE,
        ...args,
      ]);

    beforeEach(() => {
      Object.defineProperty(process.stdin, "isTTY", { value: undefined, configurable: true });
      preconditions.hasRemoteFolders([]);
      preconditions.hasRemoteDatasources([]);
      preconditions.hasRemoteTags([]);
      preconditions.canUpdateComponents();
    });

    it("should fail instead of prompting and name the flags that answer the question", async () => {
      preconditions.hasLocalSchema({
        components: [quote({ name: { type: "text", pos: 0 } })] as any,
        datasources: [],
      });
      preconditions.hasRemoteComponents([quote({ author: { type: "text", pos: 0 } })]);

      await push("--migration-format", "typed");

      expect(confirm).not.toHaveBeenCalled();
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining(
          "Generate migration files for breaking changes? Pass --migrations to generate them, which also takes detected field renames as given, --yes to generate them and accept every detected rename, or --no-migrations to skip them.",
        ),
      );
      expect(migrationFiles()).toEqual([]);
    });

    it("should remove a renamed field with --no-renames", async () => {
      preconditions.hasLocalSchema({
        components: [quote({ name: { type: "text", pos: 0 } })] as any,
        datasources: [],
      });
      preconditions.hasRemoteComponents([quote({ author: { type: "text", pos: 0 } })]);
      await push("--migration-format", "typed", "--yes", "--no-renames");

      expect(writtenFile("20261016090503-update-quote.ts")).toContain(
        "removeField({ block: 'quote', field: 'author' })",
      );
    });

    it("should accept every detected rename with --yes", async () => {
      preconditions.hasLocalSchema({
        components: [quote({ name: { type: "text", pos: 0 } })] as any,
        datasources: [],
      });
      preconditions.hasRemoteComponents([quote({ author: { type: "text", pos: 0 } })]);

      await push("--migration-format", "typed", "--yes");

      expect(confirm).not.toHaveBeenCalled();
      expect(writtenFile("20261016090503-update-quote.ts")).toContain(
        "renameField({ block: 'quote', field: 'author', to: 'name' })",
      );
    });

    it("should propose a split when a field is replaced by several similarly named ones", async () => {
      preconditions.hasLocalSchema({ components: [quote(split)] as any, datasources: [] });
      preconditions.hasRemoteComponents([quote(fullName)]);

      await push("--migration-format", "typed", "--migrations");

      const migration = writtenFile("20261016090503-update-quote.ts");
      expect(migration).toContain(
        "splitField({ block: 'quote', field: 'full_name', into: ['given_name', 'family_name'] }",
      );
      expect(migration).toContain(
        "title: 'Update quote: split full_name into given_name and family_name'",
      );
      expect(migration).not.toContain("renameField({");
    });

    it("should list a split's new fields in the order the schema defines them", async () => {
      preconditions.hasLocalSchema({
        components: [
          quote({ first_name: { type: "text", pos: 0 }, last_name: { type: "text", pos: 1 } }),
        ] as any,
        datasources: [],
      });
      preconditions.hasRemoteComponents([quote({ full_name: { type: "text", pos: 0 } })]);

      await push("--migration-format", "typed", "--migrations");

      expect(writtenFile("20261016090503-update-quote.ts")).toContain(
        "splitField({ block: 'quote', field: 'full_name', into: ['first_name', 'last_name'] }",
      );
    });

    it("should leave the pairing to the migration author when two removed fields fit two new fields equally well", async () => {
      preconditions.hasLocalSchema({
        components: [
          quote({ given_name: { type: "text", pos: 0 }, family_name: { type: "text", pos: 1 } }),
        ] as any,
        datasources: [],
      });
      preconditions.hasRemoteComponents([
        quote({ last_name: { type: "text", pos: 0 }, first_name: { type: "text", pos: 1 } }),
      ]);

      await push("--migration-format", "typed", "--yes");

      const migration = writtenFile("20261016090503-update-quote.ts");
      for (const field of ["first_name", "last_name"]) {
        expect(migration).toContain(
          `TODO: if '${field}' was renamed to 'given_name' or 'family_name', replace this removeField`,
        );
        expect(migration).toContain(`removeField({ block: 'quote', field: '${field}' })`);
      }
      expect(migration).not.toContain("renameField({ block");
      expect(migration).not.toContain("splitField({");
    });

    it("should say before the push which removed fields names can't pair with the new ones", async () => {
      preconditions.hasLocalSchema({
        components: [
          quote({ given_name: { type: "text", pos: 0 }, family_name: { type: "text", pos: 1 } }),
        ] as any,
        datasources: [],
      });
      preconditions.hasRemoteComponents([
        quote({ first_name: { type: "text", pos: 0 }, last_name: { type: "text", pos: 1 } }),
      ]);

      await push("--migration-format", "typed", "--dry-run");

      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining(
          "The names don't tell which of given_name and family_name quote.first_name and quote.last_name became, so the migration removes them. To keep their content, declare each rename with --rename quote.<field>:<new-field>.",
        ),
      );
    });

    it("should use a rename declared with --rename instead of the detected split", async () => {
      preconditions.hasLocalSchema({ components: [quote(split)] as any, datasources: [] });
      preconditions.hasRemoteComponents([quote(fullName)]);

      await push(
        "--migration-format",
        "typed",
        "--migrations",
        "--rename",
        "quote.full_name:family_name",
      );

      const migration = writtenFile("20261016090503-update-quote.ts");
      expect(migration).toContain(
        "renameField({ block: 'quote', field: 'full_name', to: 'family_name' })",
      );
      expect(migration).not.toContain("splitField");
    });

    it("should refuse a declared rename that matches no removed field", async () => {
      preconditions.hasLocalSchema({ components: [quote(split)] as any, datasources: [] });
      preconditions.hasRemoteComponents([quote(fullName)]);

      await push("--migration-format", "typed", "--migrations", "--rename", "quote.role:title");

      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining(
          "--rename quote.role:title doesn't match a field this push removes from quote.",
        ),
      );
      expect(migrationFiles()).toEqual([]);
    });

    it("should name every question it cannot ask in one error and change nothing", async () => {
      preconditions.hasLocalSchema({
        components: [
          makeMockComponent({
            name: "hero",
            is_root: true,
            schema: { title: { type: "text", pos: 0 }, body: { type: "textarea", pos: 1 } },
          }),
        ] as any,
        datasources: [],
      });
      preconditions.hasRemoteComponents([
        makeMockComponent({
          name: "banner",
          is_root: true,
          schema: { headline: { type: "text", pos: 0 }, body: { type: "textarea", pos: 1 } },
        }),
      ]);
      preconditions.hasStories({ banner: 3 });
      const writes: string[] = [];
      server.use(
        http.all(
          `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components/*`,
          ({ request }) => {
            writes.push(request.method);
            return HttpResponse.json({});
          },
        ),
      );

      await push("--migration-format", "typed");

      expect(confirm).not.toHaveBeenCalled();
      const [message] = vi
        .mocked(console.error)
        .mock.calls.find(([text]) => String(text).includes("stdin is not a terminal"))!;
      expect(message).toContain("schema push needs answers to 3 questions");
      expect(message).toContain("Rename block banner → hero (3 stories)?");
      expect(message).toContain("Generate migration files for breaking changes?");
      expect(message).toContain("Rename field hero.headline → title?");
      expect(writes).toEqual([]);
      expect(migrationFiles()).toEqual([]);
    });

    it("should name the flags that answer a possible rename on a dry run", async () => {
      preconditions.hasLocalSchema({
        components: [
          makeMockComponent({
            name: "hero",
            is_root: true,
            schema: { title: { type: "text", pos: 0 } },
          }),
        ] as any,
        datasources: [],
      });
      preconditions.hasRemoteComponents([
        makeMockComponent({
          name: "banner",
          is_root: true,
          schema: { title: { type: "text", pos: 0 } },
        }),
      ]);
      preconditions.hasStories({ banner: 3 });

      await push("--dry-run");

      expect(dryRunQuestions()).toContain(
        "Rename block banner → hero (3 stories)? Otherwise hero is created as a new block. Pass --yes or --rename-block banner:hero to rename it, or --no-renames to create hero as a new block.",
      );
    });

    it("should rename a block declared with --rename-block in the space without asking", async () => {
      const remote = makeMockComponent({
        name: "banner",
        schema: { title: { type: "text", pos: 0 } },
      });
      preconditions.hasLocalSchema({
        components: [
          makeMockComponent({ name: "hero", schema: { title: { type: "text", pos: 0 } } }),
        ] as any,
        datasources: [],
      });
      preconditions.hasRemoteComponents([remote]);
      const updates: string[] = [];
      server.use(
        http.put(
          `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components/:id`,
          async ({ request, params }) => {
            const body = (await request.json()) as { component: { name: string } };
            const updateContent = new URL(request.url).searchParams.get("update_content");
            updates.push(`${params.id}:${body.component.name}:${updateContent}`);
            return HttpResponse.json({ component: body.component });
          },
        ),
      );

      await push("--no-migrations", "--rename-block", "banner:hero");

      expect(confirm).not.toHaveBeenCalled();
      expect(updates).toEqual([`${remote.id}:hero:true`]);
    });

    describe("with --rename-block", () => {
      const block = (name: string, extra: Record<string, unknown> = {}) =>
        makeMockComponent({ name, schema: { title: { type: "text", pos: 0 } }, ...extra });
      const writes = () => {
        const methods: string[] = [];
        const record = ({ request }: { request: Request }) => {
          methods.push(request.method);
          return HttpResponse.json({ component: {} });
        };
        const url = `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components`;
        server.use(
          http.post(url, record),
          http.put(`${url}/:id`, record),
          http.delete(`${url}/:id`, record),
        );
        return methods;
      };

      it.each([
        {
          case: "a block the space doesn't have",
          remote: ["page"],
          local: ["page", "hero"],
          flags: ["banner:hero"],
          error: "--rename-block banner:hero: the space has no block banner.",
        },
        {
          case: "a block the schema still has",
          remote: ["banner"],
          local: ["banner", "hero"],
          flags: ["banner:hero"],
          error:
            "--rename-block banner:hero: the schema still has a block banner, so the push doesn't remove it.",
        },
        {
          case: "a new name the space already has",
          remote: ["banner", "hero"],
          local: ["hero"],
          flags: ["banner:hero"],
          error: "--rename-block banner:hero: the space already has a block hero.",
        },
        {
          case: "a new name the schema doesn't have",
          remote: ["banner"],
          local: ["page"],
          flags: ["banner:hero"],
          error: "--rename-block banner:hero: the schema has no block hero.",
        },
        {
          case: "one block renamed twice",
          remote: ["banner"],
          local: ["hero", "promo"],
          flags: ["banner:hero", "banner:promo"],
          error: "--rename-block banner:hero and --rename-block banner:promo both rename banner.",
        },
        {
          case: "two blocks renamed to one",
          remote: ["banner", "teaser"],
          local: ["hero"],
          flags: ["banner:hero", "teaser:hero"],
          error:
            "--rename-block banner:hero and --rename-block teaser:hero both rename a block to hero.",
        },
      ])("should refuse $case and change nothing", async ({ remote, local, flags, error }) => {
        preconditions.hasLocalSchema({
          components: local.map((name) => block(name)) as any,
          datasources: [],
        });
        preconditions.hasRemoteComponents(remote.map((name) => block(name)));
        const methods = writes();

        await push("--no-migrations", ...flags.flatMap((flag) => ["--rename-block", flag]));

        expect(console.error).toHaveBeenCalledWith(expect.stringContaining(error));
        expect(methods).toEqual([]);
      });

      it("should warn when the rename turns a content type into a nestable block", async () => {
        preconditions.hasLocalSchema({
          components: [block("hero", { is_root: false })] as any,
          datasources: [],
        });
        preconditions.hasRemoteComponents([block("banner", { is_root: true })]);
        writes();

        await push("--no-migrations", "--rename-block", "banner:hero");

        expect(console.warn).toHaveBeenCalledWith(
          expect.stringContaining(
            "--rename-block banner:hero turns the content type banner into the nestable block hero.",
          ),
        );
      });
    });

    describe("with --rename", () => {
      const person = (schema: Record<string, Record<string, unknown>>) =>
        makeMockComponent({ name: "person", schema });

      it.each([
        {
          case: "a new field the schema doesn't have",
          flag: "person.full_name:nope",
          error: "--rename person.full_name:nope: the schema has no field nope in person.",
        },
        {
          case: "a new field the block already has",
          flag: "person.full_name:age",
          error:
            "--rename person.full_name:age: person already has a field age, so the push doesn't add it.",
        },
        {
          case: "a field the push doesn't remove",
          flag: "person.age:given_name",
          error:
            "--rename person.age:given_name doesn't match a field this push removes from person.",
        },
      ])("should refuse $case and write no migration", async ({ flag, error }) => {
        preconditions.hasLocalSchema({
          components: [
            person({ given_name: { type: "text", pos: 0 }, age: { type: "number", pos: 1 } }),
          ] as any,
          datasources: [],
        });
        preconditions.hasRemoteComponents([
          person({ full_name: { type: "text", pos: 0 }, age: { type: "number", pos: 1 } }),
        ]);

        await push("--migration-format", "typed", "--rename", flag);

        expect(console.error).toHaveBeenCalledWith(expect.stringContaining(error));
        expect(migrationFiles()).toEqual([]);
      });

      it("should push without checking --rename when --no-migrations skips the migration", async () => {
        const remote = person({
          full_name: { type: "text", pos: 0 },
          age: { type: "number", pos: 1 },
        });
        preconditions.hasLocalSchema({
          components: [
            person({ given_name: { type: "text", pos: 0 }, age: { type: "number", pos: 1 } }),
          ] as any,
          datasources: [],
        });
        preconditions.hasRemoteComponents([remote]);
        const updated: string[] = [];
        server.use(
          http.put(
            `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}/components/:id`,
            async ({ request, params }) => {
              const body = (await request.json()) as { component: MockComponent };
              updated.push(String(params.id));
              return HttpResponse.json({ component: body.component });
            },
          ),
        );

        await push("--no-migrations", "--rename", "person.age:given_name");

        expect(console.warn).toHaveBeenCalledWith(
          expect.stringContaining("--rename has no effect with --no-migrations."),
        );
        expect(console.error).not.toHaveBeenCalledWith(expect.stringContaining("--rename person"));
        expect(updated).toEqual([String(remote.id)]);
      });

      it("should refuse two renames onto one field", async () => {
        preconditions.hasLocalSchema({ components: [quote(split)] as any, datasources: [] });
        preconditions.hasRemoteComponents([quote(fullName)]);

        await push(
          "--migration-format",
          "typed",
          "--rename",
          "quote.full_name:given_name",
          "--rename",
          "quote.role:given_name",
        );

        expect(console.error).toHaveBeenCalledWith(
          expect.stringContaining(
            "--rename quote.full_name:given_name and --rename quote.role:given_name both rename a field to quote.given_name.",
          ),
        );
      });

      it("should name a renamed block by its new name", async () => {
        preconditions.hasLocalSchema({
          components: [
            makeMockComponent({ name: "hero", schema: { title: { type: "text", pos: 0 } } }),
          ] as any,
          datasources: [],
        });
        preconditions.hasRemoteComponents([
          makeMockComponent({ name: "banner", schema: { headline: { type: "text", pos: 0 } } }),
        ]);

        await push(
          "--migration-format",
          "typed",
          "--rename-block",
          "banner:hero",
          "--rename",
          "banner.headline:title",
        );

        expect(console.error).toHaveBeenCalledWith(
          expect.stringContaining(
            "--rename banner.headline:title: this push renames banner to hero, so name the block by its new name: --rename hero.headline:title.",
          ),
        );
      });

      it("should generate the migration without asking and pair the fields it leaves anew", async () => {
        preconditions.hasLocalSchema({
          components: [
            person({ title: { type: "text", pos: 0 }, subtitle: { type: "text", pos: 1 } }),
          ] as any,
          datasources: [],
        });
        preconditions.hasRemoteComponents([
          person({ headline: { type: "text", pos: 0 }, sub: { type: "text", pos: 1 } }),
        ]);

        await push("--migration-format", "typed", "--yes", "--rename", "person.headline:subtitle");

        const migration = writtenFile("20261016090503-update-person.ts");
        expect(migration).toContain(
          "renameField({ block: 'person', field: 'headline', to: 'subtitle' })",
        );
        expect(migration).toContain("renameField({ block: 'person', field: 'sub', to: 'title' })");
      });

      it("should keep a declared rename and remove the field of a detected one under --yes --no-renames", async () => {
        preconditions.hasLocalSchema({
          components: [
            quote({ name: { type: "text", pos: 0 }, subtitle: { type: "text", pos: 1 } }),
          ] as any,
          datasources: [],
        });
        preconditions.hasRemoteComponents([
          quote({ author: { type: "text", pos: 0 }, sub: { type: "text", pos: 1 } }),
        ]);

        await push(
          "--migration-format",
          "typed",
          "--yes",
          "--no-renames",
          "--rename",
          "quote.author:name",
        );

        expect(confirm).not.toHaveBeenCalled();
        const migration = writtenFile("20261016090503-update-quote.ts");
        expect(migration).toContain("renameField({ block: 'quote', field: 'author', to: 'name' })");
        expect(migration).toContain("removeField({ block: 'quote', field: 'sub' })");
        expect(migration).not.toContain("field: 'sub', to:");
      });

      describe("of a field detection reads as a split", () => {
        const card = (schema: Record<string, Record<string, unknown>>) =>
          makeMockComponent({ name: "card", schema });

        beforeEach(() => {
          preconditions.hasLocalSchema({
            components: [
              card({ heading: { type: "text", pos: 0 }, subheading: { type: "text", pos: 1 } }),
            ] as any,
            datasources: [],
          });
          preconditions.hasRemoteComponents([
            card({ headline: { type: "text", pos: 0 }, subtitle: { type: "text", pos: 1 } }),
          ]);
        });

        it("should hint that another removed field may have become a new field the split claimed", async () => {
          await push(
            "--migration-format",
            "typed",
            "--yes",
            "--no-renames",
            "--rename",
            "card.headline:heading",
          );

          const migration = writtenFile("20261016090503-update-card.ts");
          expect(migration).toContain(
            "renameField({ block: 'card', field: 'headline', to: 'heading' })",
          );
          expect(migration).toContain(
            "TODO: if 'subtitle' was renamed to 'subheading', replace this removeField with renameField",
          );
          expect(migration).toContain("removeField({ block: 'card', field: 'subtitle' })");
        });

        it("should detect a rename among the fields the declared rename leaves", async () => {
          await push("--migration-format", "typed", "--yes", "--rename", "card.headline:heading");

          const migration = writtenFile("20261016090503-update-card.ts");
          expect(migration).toContain(
            "renameField({ block: 'card', field: 'headline', to: 'heading' })",
          );
          expect(migration).toContain(
            "renameField({ block: 'card', field: 'subtitle', to: 'subheading' })",
          );
        });
      });

      describe("onto a new required field", () => {
        beforeEach(() => {
          preconditions.hasLocalSchema({
            components: [person({ display_name: { type: "text", pos: 0, required: true } })] as any,
            datasources: [],
          });
          preconditions.hasRemoteComponents([person({ nickname: { type: "text", pos: 0 } })]);
        });

        it("should move the field and fill it in blocks that lack the old field", async () => {
          await push("--migrations", "--rename", "person.nickname:display_name");

          const source = writtenFile(`migrations/${DEFAULT_SPACE}/person.20261016090503.js`);
          // oxlint-disable-next-line no-new-func
          const migrate = new Function(
            source!.replace("export default function", "return function"),
          )();
          expect(migrate({ _uid: "1", component: "person", nickname: "Ada" })).toEqual({
            _uid: "1",
            component: "person",
            display_name: "Ada",
          });
          expect(migrate({ _uid: "2", component: "person" })).toEqual({
            _uid: "2",
            component: "person",
            display_name: "",
          });
        });

        it("should add the field after the rename in a typed migration", async () => {
          await push("--migration-format", "typed", "--rename", "person.nickname:display_name");

          expect(writtenFile("20261016090503-update-person.ts")).toMatch(
            /renameField\(\{ block: 'person', field: 'nickname', to: 'display_name' \}\),[\s\S]*addField\(\s*\{ block: 'person', field: 'display_name' \}/,
          );
        });
      });
    });

    it("should warn that --no-renames overrides --yes", async () => {
      preconditions.hasLocalSchema({
        components: [quote({ name: { type: "text", pos: 0 } })] as any,
        datasources: [],
      });
      preconditions.hasRemoteComponents([quote({ author: { type: "text", pos: 0 } })]);

      await push("--migration-format", "typed", "--yes", "--no-renames");

      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining("--no-renames overrides --yes"),
      );
    });

    it("should list the questions, the possible split, and no renames under --no-renames on a dry run", async () => {
      preconditions.hasLocalSchema({ components: [quote(split)] as any, datasources: [] });
      preconditions.hasRemoteComponents([quote(fullName)]);

      await push("--migration-format", "typed", "--dry-run");

      expect(dryRunQuestions()).toContain(
        "Generate migration files for breaking changes? Pass --migrations to generate them",
      );
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining(
          "Possible split: quote.full_name into given_name and family_name. The migration throws until you write the split. Pass --rename quote.full_name:<new-field> to rename the field instead.",
        ),
      );
      expect(migrationFiles()).toEqual([]);
    });

    it("should ask nothing about field renames on a dry run with --no-renames", async () => {
      preconditions.hasLocalSchema({
        components: [quote({ name: { type: "text", pos: 0 } })] as any,
        datasources: [],
      });
      preconditions.hasRemoteComponents([quote({ author: { type: "text", pos: 0 } })]);

      await push("--migration-format", "typed", "--dry-run", "--no-renames");

      expect(dryRunQuestions()).not.toContain("Rename field");
      expect(console.error).not.toHaveBeenCalledWith(expect.stringContaining("Detected rename"));
    });
  });

  it("should ask about each field rename by block and field", async () => {
    preconditions.hasLocalSchema({
      components: [
        makeMockComponent({ name: "quote", schema: { name: { type: "text", pos: 0 } } }),
      ] as any,
      datasources: [],
    });
    preconditions.hasRemoteComponents([
      makeMockComponent({ name: "quote", schema: { author: { type: "text", pos: 0 } } }),
    ]);
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);
    preconditions.canUpdateComponents();
    vi.mocked(confirm).mockResolvedValue(true);

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--migration-format",
      "typed",
    ]);

    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Rename field quote.author → name? Otherwise author is removed and name added.",
      }),
      expect.anything(),
    );
  });

  it("should skip the snapshot with --no-migration-snapshot", async () => {
    const remoteComp = makeMockComponent({
      name: "hero",
      schema: { author_name: { type: "text", pos: 0 }, title: { type: "text", pos: 1 } },
    });
    const localComp = makeMockComponent({
      name: "hero",
      schema: { author: { type: "text", pos: 0 }, title: { type: "text", pos: 1 } },
    });
    preconditions.hasLocalSchema({ components: [localComp] as any, datasources: [] });
    preconditions.hasRemoteComponents([remoteComp]);
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);
    preconditions.canUpdateComponents();

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--migration-format",
      "typed",
      "--migrations",
      "--no-migration-snapshot",
    ]);

    expect(writtenFile("20261016090503-update-hero.ts")).toContain("defineMigration<Schema>({");
    expect(writtenFile(".before.ts")).toBeUndefined();
  });

  describe("with content migrations this machine hasn't run", () => {
    const MIGRATIONS = `.storyblok/migrations/${DEFAULT_SPACE}`;
    const pushChangingHero = async (remoteSchema: Record<string, Record<string, unknown>>) => {
      const remoteComp = makeMockComponent({ name: "hero", schema: remoteSchema });
      preconditions.hasLocalSchema({
        components: [{ ...remoteComp, schema: { title: { type: "text", pos: 0 } } }] as any,
        datasources: [],
      });
      preconditions.hasRemoteComponents([remoteComp]);
      preconditions.hasRemoteFolders([]);
      preconditions.hasRemoteDatasources([]);
      preconditions.hasRemoteTags([]);
      preconditions.canUpdateComponents();
      await schemaCommand.parseAsync([
        "node",
        "test",
        "push",
        "schema.ts",
        "--space",
        DEFAULT_SPACE,
        "--no-migrations",
      ]);
    };

    beforeEach(() => {
      vol.fromJSON({
        [`${MIGRATIONS}/20261001000000-rename-card-title.ts`]: "export default {};",
        [`${MIGRATIONS}/20261002000000-split-name.ts`]: "export default {};",
        [`${MIGRATIONS}/rollbacks/run-1.json`]: JSON.stringify({
          id: "run-1",
          migration: "20261001000000-rename-card-title",
          space: DEFAULT_SPACE,
          appliedAt: "2026-10-01T00:00:00.000Z",
          stories: 1,
          blocks: 1,
        }),
      });
    });

    it("should warn about them and say to run one written for an earlier change before the push", async () => {
      await pushChangingHero({ subtitle: { type: "text", pos: 0 } });

      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining(
          `1 content migration is pending on this machine: 20261002000000-split-name. If it was written for an earlier schema change, run it with \`storyblok migrations run --space ${DEFAULT_SPACE}\` before you push: once the push changes the fields it migrates, migrations run skips its ops. If it was written for the change you're pushing, run it after the push.`,
        ),
      );
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("Schema pushed to space"));
    });

    it("should not warn when the push changes nothing", async () => {
      await pushChangingHero({ title: { type: "text", pos: 0 } });

      expect(console.warn).not.toHaveBeenCalledWith(
        expect.stringContaining("pending on this machine"),
      );
    });
  });

  it("should skip migration generation with --no-migrations", async () => {
    const remoteComp = makeMockComponent({
      name: "hero",
      schema: {
        author_name: { type: "text", pos: 0 },
      },
    });
    const localComp = makeMockComponent({
      name: "hero",
      schema: {
        author: { type: "text", pos: 0 },
      },
    });
    preconditions.hasLocalSchema({
      components: [localComp] as any,
      datasources: [],
    });
    preconditions.hasRemoteComponents([remoteComp]);
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);
    preconditions.canUpdateComponents();

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--no-migrations",
    ]);

    expect(migrationFiles()).toHaveLength(0);
    expect(confirm).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining("--migration-format"));
  });

  it("should warn that --migration-format has no effect with --no-migrations", async () => {
    const remoteComp = makeMockComponent({
      name: "hero",
      schema: { author_name: { type: "text" } },
    });
    preconditions.hasLocalSchema({
      components: [{ ...remoteComp, schema: { author: { type: "text" } } }] as any,
      datasources: [],
    });
    preconditions.hasRemoteComponents([remoteComp]);
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);
    preconditions.canUpdateComponents();

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--migration-format",
      "typed",
      "--no-migrations",
    ]);

    expect(migrationFiles()).toHaveLength(0);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("--migration-format has no effect with --no-migrations."),
    );
  });

  it("should not generate migration files when user declines", async () => {
    const remoteComp = makeMockComponent({
      name: "hero",
      schema: {
        subtitle: { type: "text", pos: 0 },
        title: { type: "text", pos: 1 },
      },
    });
    const localComp = makeMockComponent({
      name: "hero",
      schema: {
        title: { type: "text", pos: 0 },
      },
    });
    preconditions.hasLocalSchema({
      components: [localComp] as any,
      datasources: [],
    });
    preconditions.hasRemoteComponents([remoteComp]);
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);
    preconditions.canUpdateComponents();
    preconditions.declinesPrompt();

    await schemaCommand.parseAsync(["node", "test", "push", "schema.ts", "--space", DEFAULT_SPACE]);

    expect(migrationFiles()).toHaveLength(0);
  });

  it("should auto-generate migrations without prompting when --migrations is explicit", async () => {
    const remoteComp = makeMockComponent({
      name: "hero",
      schema: {
        subtitle: { type: "text", pos: 0 },
        title: { type: "text", pos: 1 },
      },
    });
    const localComp = makeMockComponent({
      name: "hero",
      schema: {
        title: { type: "text", pos: 0 },
      },
    });
    preconditions.hasLocalSchema({
      components: [localComp] as any,
      datasources: [],
    });
    preconditions.hasRemoteComponents([remoteComp]);
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);
    preconditions.canUpdateComponents();

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--migration-format",
      "typed",
      "--migrations",
    ]);

    // Should generate without prompting
    expect(migrationFiles()).toEqual([
      expect.stringMatching(/20261016090503-update-hero\.before\.ts$/),
      expect.stringMatching(/20261016090503-update-hero\.ts$/),
    ]);
    // confirm should NOT have been called (auto-generate mode)
    expect(confirm).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("Generated migrations are scaffolds"),
    );
    expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining("deprecated"));
  });

  it("should ask before generating typed migrations without an explicit --migrations", async () => {
    const remoteComp = makeMockComponent({
      name: "hero",
      schema: { subtitle: { type: "text", pos: 0 }, title: { type: "text", pos: 1 } },
    });
    const localComp = makeMockComponent({
      name: "hero",
      schema: { title: { type: "text", pos: 0 } },
    });
    preconditions.hasLocalSchema({ components: [localComp] as any, datasources: [] });
    preconditions.hasRemoteComponents([remoteComp]);
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);
    preconditions.canUpdateComponents();
    vi.mocked(confirm).mockResolvedValue(true);

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--migration-format",
      "typed",
    ]);

    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Generate migration files for breaking changes?" }),
      expect.anything(),
    );
    expect(migrationFiles()).toEqual([
      expect.stringMatching(/20261016090503-update-hero\.before\.ts$/),
      expect.stringMatching(/20261016090503-update-hero\.ts$/),
    ]);
  });

  it("should log assumed renames when --migrations is explicit", async () => {
    const remoteComp = makeMockComponent({
      name: "hero",
      schema: {
        author_name: { type: "text", pos: 0 },
        title: { type: "text", pos: 1 },
      },
    });
    const localComp = makeMockComponent({
      name: "hero",
      schema: {
        author: { type: "text", pos: 0 },
        title: { type: "text", pos: 1 },
      },
    });
    preconditions.hasLocalSchema({
      components: [localComp] as any,
      datasources: [],
    });
    preconditions.hasRemoteComponents([remoteComp]);
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);
    preconditions.canUpdateComponents();

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--migrations",
    ]);

    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("Assumed rename"));
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("author_name"));
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("author"));
  });

  it("should generate migration for type changes", async () => {
    const remoteComp = makeMockComponent({
      name: "hero",
      schema: {
        rating: { type: "text", pos: 0 },
        title: { type: "text", pos: 1 },
      },
    });
    const localComp = makeMockComponent({
      name: "hero",
      schema: {
        rating: { type: "number", pos: 0 },
        title: { type: "text", pos: 1 },
      },
    });
    preconditions.hasLocalSchema({
      components: [localComp] as any,
      datasources: [],
    });
    preconditions.hasRemoteComponents([remoteComp]);
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);
    preconditions.canUpdateComponents();
    preconditions.confirmsMigrations();

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--migration-format",
      "typed",
    ]);

    expect(writtenFile("20261016090503-update-hero.ts")).toContain(
      "coerceField({ block: 'hero', field: 'rating', from: 'string', to: 'number' })",
    );
  });

  it("should point out a possible rename when a removed field matches a new required field", async () => {
    preconditions.hasLocalSchema({
      components: [
        makeMockComponent({
          name: "teaser",
          schema: { headline: { type: "text", pos: 0, required: true } },
        }),
      ] as any,
      datasources: [],
    });
    preconditions.hasRemoteComponents([
      makeMockComponent({ name: "teaser", schema: { title: { type: "text", pos: 0 } } }),
    ]);
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);
    preconditions.canUpdateComponents();

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--migration-format",
      "typed",
      "--migrations",
    ]);

    const migration = writtenFile("20261016090503-update-teaser.ts");
    expect(commentsIn(migration)).toContain(
      "TODO: if 'title' was renamed to 'headline', replace this removeField with renameField, or the content of 'title' is lost.",
    );
    expect(migration).toMatch(/lost\.\n\s+removeField\(\{ block: 'teaser', field: 'title' \}\),/);
    // Replacing the removeField with renameField keeps the addField after it,
    // which fills headline in blocks that lack title.
    expect(migration).toMatch(
      /removeField\(\{ block: 'teaser', field: 'title' \}\),[\s\S]*addField\(\s*\{ block: 'teaser', field: 'headline' \}/,
    );
  });

  it("should name each new field of the removed field's type as a possible rename", async () => {
    preconditions.hasLocalSchema({
      components: [
        makeMockComponent({
          name: "author",
          schema: {
            x_handle: { type: "text", pos: 0 },
            role: { type: "text", pos: 1, required: true },
            avatar: { type: "asset", pos: 2 },
          },
        }),
      ] as any,
      datasources: [],
    });
    preconditions.hasRemoteComponents([
      makeMockComponent({
        name: "author",
        schema: {
          x_account: { type: "text", pos: 0 },
          instagram_account: { type: "text", pos: 1 },
        },
      }),
    ]);
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);
    preconditions.canUpdateComponents();

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--migration-format",
      "typed",
      "--migrations",
    ]);

    const migration = writtenFile("20261016090503-update-author.ts");
    expect(commentsIn(migration)).toContain(
      "TODO: if 'x_account' was renamed to 'x_handle' or 'role', replace this removeField with renameField, or the content of 'x_account' is lost.",
    );
    expect(migration).not.toContain("addField({ block: 'author', field: 'x_handle'");
    expect(migration).not.toContain("'avatar'");
  });

  it("should not treat switching among text, textarea, and markdown as breaking", async () => {
    preconditions.hasLocalSchema({
      components: [
        makeMockComponent({ name: "hero", schema: { body: { type: "markdown", pos: 0 } } }),
      ] as any,
      datasources: [],
    });
    preconditions.hasRemoteComponents([
      makeMockComponent({ name: "hero", schema: { body: { type: "textarea", pos: 0 } } }),
    ]);
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);
    preconditions.canUpdateComponents();

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--migrations",
    ]);

    expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining("breaking change"));
    expect(migrationFiles()).toEqual([]);
  });

  it("should quote a --path with spaces in the run hint", async () => {
    preconditions.hasLocalSchema({
      components: [
        makeMockComponent({ name: "hero", schema: { title: { type: "text", pos: 0 } } }),
      ] as any,
      datasources: [],
    });
    preconditions.hasRemoteComponents([
      makeMockComponent({
        name: "hero",
        schema: { subtitle: { type: "text", pos: 0 }, title: { type: "text", pos: 1 } },
      }),
    ]);
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);
    preconditions.canUpdateComponents();

    // `--path` is a global option, so it lives on the root program.
    const program = schemaCommand.parent;
    if (!program) throw new Error("schema command is not registered on the program");
    const previousPath: unknown = program.getOptionValue("path");
    program.setOptionValue("path", "my project");
    try {
      await schemaCommand.parseAsync([
        "node",
        "test",
        "push",
        "schema.ts",
        "--space",
        DEFAULT_SPACE,
        "--migration-format",
        "typed",
        "--migrations",
      ]);
    } finally {
      program.setOptionValue("path", previousPath);
    }

    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining(
        `storyblok migrations run --space ${DEFAULT_SPACE} --path 'my project'`,
      ),
    );
  });

  it("should remove the migration when the push fails before any block is updated", async () => {
    preconditions.hasLocalSchema({
      components: [
        makeMockComponent({ name: "hero", schema: { title: { type: "text", pos: 0 } } }),
      ] as any,
      datasources: [],
    });
    preconditions.hasRemoteComponents([
      makeMockComponent({
        name: "hero",
        schema: { subtitle: { type: "text", pos: 0 }, title: { type: "text", pos: 1 } },
      }),
    ]);
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);
    preconditions.failsToUpdateComponents();

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--migrations",
      "--migration-format",
      "typed",
    ]);

    expect(migrationFiles()).toEqual([]);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("before any block with breaking changes was updated"),
    );
  });

  it("should keep the migration for the blocks a failed push updated", async () => {
    const remoteArticle = makeMockComponent({
      name: "article",
      schema: { slug_override: { type: "text", pos: 0 } },
    });
    const remoteTeaser = makeMockComponent({
      name: "teaser",
      schema: { link: { type: "text", pos: 0 }, title: { type: "text", pos: 1 } },
    });
    const localArticle = { ...remoteArticle, schema: { slug_custom: { type: "text", pos: 0 } } };
    const localTeaser = { ...remoteTeaser, schema: { title: { type: "text", pos: 0 } } };
    preconditions.hasLocalSchema({
      components: [localArticle, localTeaser] as any,
      datasources: [],
    });
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);
    preconditions.updatesOnlyComponent(localArticle, [remoteArticle, remoteTeaser]);

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--migrations",
      "--migration-format",
      "typed",
    ]);

    expect(migrationFiles()).toEqual([
      expect.stringMatching(/\d{14}-update-article\.before\.ts$/),
      expect.stringMatching(/\d{14}-update-article\.ts$/),
    ]);
    const migration = writtenFile("-update-article.ts");
    expect(migration).toContain(
      "renameField({ block: 'article', field: 'slug_override', to: 'slug_custom' })",
    );
    expect(migration).not.toContain("teaser");
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        "The push failed, but it updated article. The migration for it was kept:",
      ),
    );
  });

  it("should keep the migration for a block a failed push updated that an editor changed since", async () => {
    const remoteArticle = makeMockComponent({
      name: "article",
      schema: { slug_override: { type: "text", pos: 0 } },
    });
    const remoteTeaser = makeMockComponent({
      name: "teaser",
      schema: { link: { type: "text", pos: 0 }, title: { type: "text", pos: 1 } },
    });
    const localArticle = { ...remoteArticle, schema: { slug_custom: { type: "text", pos: 0 } } };
    const localTeaser = { ...remoteTeaser, schema: { title: { type: "text", pos: 0 } } };
    const editedArticle = {
      ...localArticle,
      schema: { ...localArticle.schema, intro: { type: "text", pos: 1 } },
    };
    preconditions.hasLocalSchema({
      components: [localArticle, localTeaser] as any,
      datasources: [],
    });
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);
    preconditions.updatesOnlyComponent(localArticle, [remoteArticle, remoteTeaser], editedArticle);

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--migrations",
      "--migration-format",
      "typed",
    ]);

    expect(migrationFiles()).toEqual([
      expect.stringMatching(/\d{14}-update-article\.before\.ts$/),
      expect.stringMatching(/\d{14}-update-article\.ts$/),
    ]);
    expect(writtenFile("-update-article.ts")).toContain(
      "renameField({ block: 'article', field: 'slug_override', to: 'slug_custom' })",
    );
  });

  it("should report the push error and still record the failed push when keeping its migration fails", async () => {
    const remoteArticle = makeMockComponent({
      name: "article",
      schema: { slug_override: { type: "text", pos: 0 } },
    });
    const remoteTeaser = makeMockComponent({
      name: "teaser",
      schema: { link: { type: "text", pos: 0 }, title: { type: "text", pos: 1 } },
    });
    const localArticle = { ...remoteArticle, schema: { slug_custom: { type: "text", pos: 0 } } };
    const localTeaser = { ...remoteTeaser, schema: { title: { type: "text", pos: 0 } } };
    preconditions.hasLocalSchema({
      components: [localArticle, localTeaser] as any,
      datasources: [],
    });
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);
    preconditions.updatesOnlyComponent(localArticle, [remoteArticle, remoteTeaser]);
    const { saveToFile } = filesystem;
    const save = vi.spyOn(filesystem, "saveToFile").mockImplementation(async (file, ...rest) => {
      if (file.endsWith("-update-article.ts")) throw new Error("Disk full");
      return saveToFile(file, ...rest);
    });
    onTestFinished(() => save.mockRestore());

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--migrations",
      "--migration-format",
      "typed",
    ]);

    const printed = vi.mocked(console.error).mock.calls.flat().join("\n");
    expect(printed).toContain("Failed to update component teaser");
    expect(printed).not.toContain("Disk full");
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringMatching(/Disk full[\s\S]*-update-article-teaser\.ts/),
    );
    const [changeset] = Object.entries(vol.toJSON()).filter(([file]) =>
      file.includes("schema/changesets/"),
    );
    expect(JSON.parse(String(changeset[1]))).toMatchObject({
      changes: [
        { name: "article", type: "component" },
        { name: "teaser", type: "component", failed: true },
      ],
      migrations: [],
    });
  });

  it("should leave the blocks a failed push didn't change out of migrations generate --snapshot before-push", async () => {
    const remoteArticle = makeMockComponent({
      name: "article",
      schema: { slug_override: { type: "text", pos: 0 } },
    });
    const remoteTeaser = makeMockComponent({
      name: "teaser",
      schema: { link: { type: "text", pos: 0 }, title: { type: "text", pos: 1 } },
    });
    const localArticle = { ...remoteArticle, schema: { slug_custom: { type: "text", pos: 0 } } };
    const localTeaser = { ...remoteTeaser, schema: { title: { type: "text", pos: 0 } } };
    preconditions.hasLocalSchema({
      components: [localArticle, localTeaser] as any,
      datasources: [],
    });
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);
    preconditions.updatesOnlyComponent(localArticle, [remoteArticle, remoteTeaser]);
    vol.fromJSON({ "schema.ts": "export type Schema = {};" });
    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--no-migrations",
    ]);
    vi.mocked(console.error).mockClear();

    const generate = (block: string) =>
      migrationsCommand.parseAsync([
        "node",
        "test",
        "generate",
        block,
        "--space",
        DEFAULT_SPACE,
        "--format",
        "typed",
        "--schema",
        "schema.ts",
        "--snapshot",
        "before-push",
      ]);
    await generate("article");
    await generate("teaser");

    expect(writtenFile("-article.before.ts")).toContain("defineField('slug_override'");
    expect(writtenFile("-teaser.ts")).toBeUndefined();
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining(
        `No schema push to space ${DEFAULT_SPACE} recorded a change to teaser`,
      ),
    );
  });

  it("should not count the migration a push wrote as written after it in migrations generate", async () => {
    const remoteComp = makeMockComponent({
      name: "hero",
      schema: { author_name: { type: "text" } },
    });
    preconditions.hasLocalSchema({
      components: [{ ...remoteComp, schema: { author: { type: "text" } } }] as any,
      datasources: [],
    });
    preconditions.hasRemoteComponents([remoteComp]);
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);
    preconditions.canUpdateComponents();
    vol.fromJSON({ "schema.ts": "export type Schema = {};" });
    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--migration-format",
      "typed",
      "--migrations",
    ]);
    expect(writtenFile("-update-hero.ts")).toBeDefined();
    vi.setSystemTime(Date.now() + 60_000);

    await migrationsCommand.parseAsync([
      "node",
      "test",
      "generate",
      "hero",
      "--space",
      DEFAULT_SPACE,
      "--format",
      "typed",
      "--schema",
      "schema.ts",
    ]);

    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("schema push changed hero at"),
    );
  });

  it("should write one .js migration per block by default", async () => {
    const remoteComp = makeMockComponent({
      name: "hero",
      schema: {
        author_name: { type: "text", pos: 0 },
        title: { type: "text", pos: 1 },
      },
    });
    const localComp = makeMockComponent({
      name: "hero",
      schema: {
        author: { type: "text", pos: 0 },
        title: { type: "text", pos: 1 },
      },
    });
    preconditions.hasLocalSchema({
      components: [localComp] as any,
      datasources: [],
    });
    preconditions.hasRemoteComponents([remoteComp]);
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);
    preconditions.canUpdateComponents();

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--migrations",
    ]);

    const migrationFile = Object.entries(vol.toJSON()).find(
      ([filename]) =>
        filename.includes("migrations/") && filename.includes("hero.") && filename.endsWith(".js"),
    );
    expect(migrationFile).toBeDefined();
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        ".js migration functions are deprecated and will be removed in the next major version. Pass --migration-format typed to write a typed content migration instead.",
      ),
    );
    expect(migrationFile![1]).toContain(
      "Review this migration before running it against your space.",
    );
    expect(migrationFile![1]).toContain("Generated migrations are scaffolds");
    // oxlint-disable-next-line no-new-func
    const migrate = new Function(
      migrationFile![1]!.replace("export default function", "return function"),
    )();
    const migrated = migrate({ _uid: "1", component: "hero", author_name: "Ada", title: "Hi" });
    expect(Object.entries(migrated)).toEqual([
      ["_uid", "1"],
      ["component", "hero"],
      ["author", "Ada"],
      ["title", "Hi"],
    ]);
  });

  it.each(["../hero", "hero/v2"])(
    "should write the .js migration of block %s inside the migrations directory",
    async (name) => {
      const remoteComp = makeMockComponent({
        name,
        schema: { author_name: { type: "text", pos: 0 }, title: { type: "text", pos: 1 } },
      });
      const localComp = {
        ...remoteComp,
        schema: { author: { type: "text", pos: 0 }, title: { type: "text", pos: 1 } },
      };
      preconditions.hasLocalSchema({ components: [localComp] as any, datasources: [] });
      preconditions.hasRemoteComponents([remoteComp]);
      preconditions.hasRemoteFolders([]);
      preconditions.hasRemoteDatasources([]);
      preconditions.hasRemoteTags([]);
      preconditions.canUpdateComponents();

      await schemaCommand.parseAsync([
        "node",
        "test",
        "push",
        "schema.ts",
        "--space",
        DEFAULT_SPACE,
        "--migrations",
      ]);

      const files = Object.keys(vol.toJSON()).filter((file) => file.endsWith(".js"));
      expect(files).toEqual([
        expect.stringMatching(new RegExp(`/migrations/${DEFAULT_SPACE}/[^/]+\\.js$`)),
      ]);
    },
  );

  it("should not write migration files when --dry-run is used with explicit --migrations", async () => {
    const remoteComp = makeMockComponent({
      name: "hero",
      schema: {
        author_name: { type: "text", pos: 0 },
        title: { type: "text", pos: 1 },
      },
    });
    const localComp = makeMockComponent({
      name: "hero",
      schema: {
        author: { type: "text", pos: 0 },
        title: { type: "text", pos: 1 },
      },
    });
    preconditions.hasLocalSchema({
      components: [localComp] as any,
      datasources: [],
    });
    preconditions.hasRemoteComponents([remoteComp]);
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--dry-run",
      "--migrations",
    ]);

    expect(migrationFiles()).toHaveLength(0);
    expect(confirm).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("Dry run"));
  });

  it("should not prompt or write files when --dry-run is used with default migrations", async () => {
    const remoteComp = makeMockComponent({
      name: "hero",
      schema: {
        subtitle: { type: "text", pos: 0 },
        title: { type: "text", pos: 1 },
      },
    });
    const localComp = makeMockComponent({
      name: "hero",
      schema: {
        title: { type: "text", pos: 0 },
      },
    });
    preconditions.hasLocalSchema({
      components: [localComp] as any,
      datasources: [],
    });
    preconditions.hasRemoteComponents([remoteComp]);
    preconditions.hasRemoteFolders([]);
    preconditions.hasRemoteDatasources([]);
    preconditions.hasRemoteTags([]);

    await schemaCommand.parseAsync([
      "node",
      "test",
      "push",
      "schema.ts",
      "--space",
      DEFAULT_SPACE,
      "--dry-run",
    ]);

    // Must not prompt — dry-run is non-interactive
    expect(confirm).not.toHaveBeenCalled();
    expect(migrationFiles()).toHaveLength(0);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("Dry run"));
  });
});
