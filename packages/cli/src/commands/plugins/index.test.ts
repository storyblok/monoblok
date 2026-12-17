import { Readable } from "node:stream";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { vol } from "memfs";
import { confirm } from "@inquirer/prompts";
import { getStdinTarget } from "../../lib/ui/stream-target";
import { resetLogger } from "../../lib/logger/logger";
import { resetReporter } from "../../lib/reporter/reporter";
import { loadConfigLayers } from "../../lib/config/helpers";
import { session } from "../../session";
import { pluginsCommand } from ".";

vi.mock("../../lib/config/helpers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/config/helpers")>()),
  loadConfigLayers: vi.fn(async () => []),
}));

vi.mock("@inquirer/prompts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@inquirer/prompts")>()),
  confirm: vi.fn(),
}));

// Whether stdin carries data is an `fstat` on fd 0, which the test runner's own
// stdin decides. Pinned per test.
vi.mock("../../lib/ui/stream-target", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/ui/stream-target")>()),
  getStdinTarget: vi.fn(() => "terminal"),
}));

const SPACE = "12345";
const SPACE_ID = Number(SPACE);
const OTHER_SPACE_ID = 777;
const MAPI = "https://mapi.storyblok.com/v1";
const VENDOR_SESSION = "vendor-session-token";

interface FakeApp {
  id: number;
  slug: string;
  name: string;
  plan_level: number | null;
  enable_space_settings: boolean;
  embedded_app_url: string | null;
  terms: { id: number; key: string; name: string; url: string }[];
}

interface FakeFieldType {
  id: number;
  name: string;
  space_ids: number[];
  owner: "user" | "org" | "partner";
  /** Owned by the caller, so `only_mine` lists it. */
  mine: boolean;
  /** Visible to the caller, who can't change its spaces: someone else's. */
  readOnly?: true;
}

interface Write {
  method: string;
  path: string;
  body?: unknown;
}

const TASKS: FakeApp = {
  id: 1,
  slug: "tasks",
  name: "Task Manager",
  plan_level: 2,
  enable_space_settings: false,
  embedded_app_url: null,
  terms: [],
};
const SHARED_COMPONENTS: FakeApp = {
  id: 2,
  slug: "sharedspace",
  name: "Shared components",
  plan_level: null,
  enable_space_settings: false,
  embedded_app_url: null,
  terms: [],
};
const CUSTOM_PLUGIN: FakeApp = {
  id: 3,
  slug: "my-plugin",
  name: "My plugin",
  plan_level: null,
  enable_space_settings: true,
  embedded_app_url: "https://plugin.example.com",
  terms: [],
};
const AI_TRANSLATION: FakeApp = {
  id: 9,
  slug: "ai_translation",
  name: "AI translation",
  plan_level: null,
  enable_space_settings: false,
  embedded_app_url: null,
  terms: [{ id: 41, key: "ai_terms", name: "AI terms", url: "https://example.com/ai-terms" }],
};

/** A space's plugins and the caller's field plugins behind the Management API. */
const api = {
  catalog: [TASKS, SHARED_COMPONENTS, CUSTOM_PLUGIN],
  lab: [AI_TRANSLATION],
  installed: new Map<number, Record<string, unknown>>(),
  fieldTypes: [] as FakeFieldType[],
  /** The IDs of the terms the space accepted, by whichever user. */
  acceptedTermIds: [] as number[],
  writes: [] as Write[],
};

const findApp = (key: string) =>
  [...api.catalog, ...api.lab].find((app) => String(app.id) === key || app.slug === key);

function provision(app: FakeApp, settings: Record<string, unknown> | null = null) {
  return {
    app_id: app.id,
    slug: app.slug,
    name: app.name,
    plan_level: app.plan_level,
    in_sidebar: false,
    in_toolbar: false,
    sidebar_icon: null,
    enable_space_settings: app.enable_space_settings,
    space_level_settings: settings,
    public_config: null,
    session: VENDOR_SESSION,
  };
}

const fullFieldType = (fieldType: FakeFieldType) => ({
  id: fieldType.id,
  name: fieldType.name,
  body: "module.exports = {}",
  compiled_body: null,
  space_ids: fieldType.space_ids,
  options: [],
  last_versions: [],
  belongs_to_org: fieldType.owner === "org",
  belongs_to_partner: fieldType.owner === "partner",
  user: null,
});

const isRecordValue = (value: unknown) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const notFound = () =>
  HttpResponse.json({ error: "This record could not be found" }, { status: 404 });

const wrongSpace = (space: unknown) => String(space) !== SPACE;

function updateFieldType(owner: FakeFieldType["owner"], endpoint: string) {
  return http.put<{ id: string }, { field_type: { space_ids: number[] } }>(
    `${MAPI}/${endpoint}/:id`,
    async ({ params, request }) => {
      const body = await request.json();
      api.writes.push({ method: "PUT", path: `/${endpoint}/${params.id}`, body });
      const fieldType = api.fieldTypes.find(
        (candidate) => candidate.id === Number(params.id) && candidate.owner === owner,
      );
      if (!fieldType || fieldType.readOnly) {
        return notFound();
      }
      fieldType.space_ids = body.field_type.space_ids;
      return new HttpResponse(null, { status: 204 });
    },
  );
}

const server = setupServer(
  http.get(`${MAPI}/spaces/:space/app_provisions`, ({ params }) =>
    wrongSpace(params.space)
      ? notFound()
      : HttpResponse.json({ app_provisions: [...api.installed.values()] }),
  ),
  http.post<{ space: string }, { app_provision: { app_id: number } }>(
    `${MAPI}/spaces/:space/app_provisions`,
    async ({ request }) => {
      const body = await request.json();
      api.writes.push({ method: "POST", path: "/app_provisions", body });
      const app = findApp(String(body.app_provision.app_id));
      if (!app) {
        return notFound();
      }
      api.installed.set(app.id, provision(app));
      return HttpResponse.json({ app_provision: api.installed.get(app.id) }, { status: 201 });
    },
  ),
  http.get(`${MAPI}/spaces/:space/app_provisions/:id`, ({ params }) => {
    const installed = api.installed.get(Number(params.id));
    const app = findApp(String(params.id));
    return installed && app
      ? HttpResponse.json({ app_provision: installed, app, granted: false })
      : notFound();
  }),
  http.patch<{ space: string; id: string }, { app_provision: Record<string, unknown> }>(
    `${MAPI}/spaces/:space/app_provisions/:id`,
    async ({ params, request }) => {
      const body = await request.json();
      api.writes.push({ method: "PATCH", path: `/app_provisions/${params.id}`, body });
      const installed = api.installed.get(Number(params.id));
      if (!installed) {
        return notFound();
      }
      // What the API answers when it drops every key of the body: it drops
      // settings unless the plugin has some, and drops null settings.
      const kept = Object.values(body.app_provision).filter(isRecordValue);
      if (!installed.enable_space_settings || kept.length === 0) {
        return HttpResponse.json(
          { error: "You are not authorized to access this App." },
          { status: 401 },
        );
      }
      Object.assign(installed, body.app_provision);
      return HttpResponse.json({ app_provision: installed });
    },
  ),
  http.delete(`${MAPI}/spaces/:space/app_provisions/:id`, ({ params }) => {
    api.writes.push({ method: "DELETE", path: `/app_provisions/${params.id}` });
    return api.installed.delete(Number(params.id))
      ? new HttpResponse(null, { status: 204 })
      : notFound();
  }),
  http.get(`${MAPI}/apps`, ({ request }) => {
    const page = Number(new URL(request.url).searchParams.get("page") ?? 1);
    return HttpResponse.json({ apps: page === 1 ? api.catalog : [] });
  }),
  http.get(`${MAPI}/apps/:id`, ({ params }) => {
    const app = api.catalog.find(
      (candidate) => String(candidate.id) === params.id || candidate.slug === params.id,
    );
    return app ? HttpResponse.json({ app }) : notFound();
  }),
  http.get(`${MAPI}/spaces/:space/lab_apps`, () =>
    HttpResponse.json({
      allowed_apps: api.lab.map(({ id, name, slug, terms }) => ({ id, name, slug, terms })),
    }),
  ),
  http.get(`${MAPI}/spaces/:space`, ({ params }) =>
    wrongSpace(params.space)
      ? notFound()
      : HttpResponse.json({ space: { id: SPACE_ID, disclaimer_ids: api.acceptedTermIds } }),
  ),
  http.post<never, { space_id: number; disclaimer: string }>(
    `${MAPI}/disclaimers`,
    async ({ request }) => {
      const body = await request.json();
      api.writes.push({ method: "POST", path: "/disclaimers", body });
      const term = api.lab.flatMap((app) => app.terms).find(({ key }) => key === body.disclaimer);
      if (!term) {
        return notFound();
      }
      // The API refuses terms another user accepted for the space before.
      if (api.acceptedTermIds.includes(term.id)) {
        return HttpResponse.json(
          { error: { disclaimer_id: ["has already been taken"] } },
          { status: 422 },
        );
      }
      api.acceptedTermIds.push(term.id);
      return HttpResponse.json({ disclaimer: term });
    },
  ),
  http.get(`${MAPI}/field_types`, ({ request }) => {
    const query = new URL(request.url).searchParams;
    const search = query.get("search");
    // Searching leaves out the organization's field plugins.
    const matches = api.fieldTypes.filter(
      (fieldType) =>
        (!query.has("only_mine") || fieldType.mine) &&
        (search === null || (fieldType.owner !== "org" && fieldType.name.includes(search))),
    );
    return HttpResponse.json({
      field_types: matches.map(({ id, name }) => ({ id, name, approved_version: null })),
    });
  }),
  http.get(`${MAPI}/field_types/:id`, ({ params }) => {
    const fieldType = api.fieldTypes.find(
      (candidate) => String(candidate.id) === params.id || candidate.name === params.id,
    );
    return fieldType ? HttpResponse.json({ field_type: fullFieldType(fieldType) }) : notFound();
  }),
  http.get(`${MAPI}/org_field_types`, () =>
    HttpResponse.json({
      field_types: api.fieldTypes
        .filter((fieldType) => fieldType.owner === "org")
        .map(({ id, name }) => ({ id, name, approved_version: null })),
    }),
  ),
  // The caller is no partner.
  http.get(`${MAPI}/partner_field_types`, () =>
    HttpResponse.json({ error: "Unauthorized" }, { status: 401 }),
  ),
  updateFieldType("user", "field_types"),
  updateFieldType("org", "org_field_types"),
  updateFieldType("partner", "partner_field_types"),
);

const cleanups: (() => void)[] = [];

function setTTY(stream: NodeJS.ReadStream | NodeJS.WriteStream, value: boolean) {
  const original = Object.getOwnPropertyDescriptor(stream, "isTTY");
  Object.defineProperty(stream, "isTTY", { value, configurable: true });
  cleanups.push(() => {
    if (original) {
      Object.defineProperty(stream, "isTTY", original);
    } else {
      delete (stream as { isTTY?: boolean }).isTTY;
    }
  });
}

const preconditions = {
  hasInstalled(app: FakeApp, settings: Record<string, unknown> | null = null) {
    api.installed.set(app.id, provision(app, settings));
  },
  hasFieldPlugins(...fieldTypes: FakeFieldType[]) {
    api.fieldTypes.push(...fieldTypes);
  },
  /** Someone accepted the terms for the space before, in Storyblok or in an earlier run. */
  spaceAcceptedTerms(app: FakeApp) {
    api.acceptedTermIds.push(...app.terms.map(({ id }) => id));
  },
  stdinIsATerminal() {
    setTTY(process.stdin, true);
  },
  stderrIsATerminal() {
    setTTY(process.stderr, true);
  },
  /** stdin is a pipe carrying `text`, as in `… | storyblok plugins …`. */
  stdinCarries(text: string) {
    vi.mocked(getStdinTarget).mockReturnValue("pipe");
    const stdin = Readable.from([text]);
    const original = Object.getOwnPropertyDescriptor(process, "stdin");
    Object.defineProperty(process, "stdin", { value: stdin, configurable: true });
    cleanups.push(() => {
      if (original) {
        Object.defineProperty(process, "stdin", original);
      }
    });
  },
  /** The plugin endpoints refuse OAuth logins, as the API does for endpoints without scopes. */
  loggedInWithOAuthTheEndpointsRefuse() {
    session().state = {
      isLoggedIn: true,
      region: "eu",
      envLogin: false,
      authType: "oauth",
      oauthTokenProvider: async () => "oauth-access-token",
    };
    vi.mocked(session().initializeSession).mockImplementation(async () => {});
    server.use(
      http.get(`${MAPI}/spaces/:space/app_provisions`, () =>
        HttpResponse.json(
          { error: "This endpoint does not support this token type" },
          { status: 403 },
        ),
      ),
    );
  },
};

const stdoutWrites: string[] = [];

function stdoutLines(): Record<string, unknown>[] {
  return stdoutWrites
    .join("")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line));
}

function stderrText(): string {
  return vi
    .mocked(console.error)
    .mock.calls.map((args) => args.map(String).join(" "))
    .join("\n");
}

function stderrErrors(): Record<string, unknown>[] {
  return stderrText()
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line));
}

function run(...args: string[]) {
  return pluginsCommand.parseAsync(["node", "test", ...args]);
}

const writesTo = (path: string) => api.writes.filter((write) => write.path === path);

describe("plugins command", () => {
  beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
  beforeEach(() => {
    resetLogger();
    resetReporter();
    api.installed.clear();
    api.lab = [AI_TRANSLATION];
    api.fieldTypes = [];
    api.acceptedTermIds = [];
    api.writes = [];
    stdoutWrites.length = 0;
    process.exitCode = undefined;
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
      stdoutWrites.push(String(chunk));
      return true;
    });
  });
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) {
      cleanup();
    }
    vi.restoreAllMocks();
    vi.mocked(getStdinTarget).mockReturnValue("terminal");
    vi.mocked(confirm).mockReset();
    vi.mocked(loadConfigLayers).mockResolvedValue([]);
    // Back to the logged-in session the test setup provides.
    vi.mocked(session().initializeSession).mockReset();
    vol.reset();
    server.resetHandlers();
    process.exitCode = undefined;
  });
  afterAll(() => server.close());

  describe("list", () => {
    it("should print the installed space plugins and the assigned field plugins", async () => {
      preconditions.hasInstalled(TASKS);
      preconditions.hasFieldPlugins(
        { id: 501, name: "color-picker", space_ids: [SPACE_ID], owner: "user", mine: true },
        { id: 502, name: "unassigned", space_ids: [OTHER_SPACE_ID], owner: "user", mine: true },
        { id: 503, name: "org-picker", space_ids: [SPACE_ID], owner: "org", mine: false },
      );

      await run("list", "--space", SPACE);

      expect(stdoutLines()).toEqual([
        { type: "space", id: TASKS.id, slug: "tasks", name: "Task Manager", plan_level: 2 },
        { type: "field", id: 501, name: "color-picker", owner: "user" },
        { type: "field", id: 503, name: "org-picker", owner: "org" },
      ]);
    });

    it("should leave out settings and the plugin's session token", async () => {
      preconditions.hasInstalled(CUSTOM_PLUGIN, { region: "eu" });

      await run("list", "--type", "space", "--space", SPACE);

      expect(stdoutLines()[0]).not.toHaveProperty("space_level_settings");
      expect(stdoutWrites.join("")).not.toContain(VENDOR_SESSION);
    });

    it("should list the plugins the space can install, lab plugins included", async () => {
      preconditions.hasInstalled(TASKS);

      await run("list", "--available", "--type", "space", "--space", SPACE);

      expect(stdoutLines().map((line) => [line.slug, line.lab])).toEqual([
        ["sharedspace", undefined],
        ["my-plugin", undefined],
        ["ai_translation", true],
      ]);
    });

    it("should list the field plugins the caller can assign to the space", async () => {
      preconditions.hasFieldPlugins(
        { id: 501, name: "color-picker", space_ids: [SPACE_ID], owner: "user", mine: true },
        { id: 502, name: "unassigned", space_ids: [], owner: "user", mine: true },
      );

      await run("list", "--available", "--type", "field", "--space", SPACE);

      expect(stdoutLines().map((line) => line.name)).toEqual(["unassigned"]);
    });

    it("should say that listing an organization's field plugins takes the admin role", async () => {
      preconditions.stderrIsATerminal();
      // What the API answers an organization member without the admin role.
      server.use(
        http.get(`${MAPI}/org_field_types`, () =>
          HttpResponse.json({ error: "Forbidden" }, { status: 403 }),
        ),
      );

      await run("list", "--type", "field", "--space", SPACE);

      expect(process.exitCode).toBeUndefined();
      expect(stderrText()).toMatch(/organization's field plugins.*admin/);
    });

    it("should fail once for a space the caller can't see", async () => {
      await run("list", "--space", "999");

      expect(process.exitCode).toBe(1);
      expect(stderrErrors()).toEqual([expect.objectContaining({ status: 404 })]);
    });

    it("should say what to do when an OAuth login can't use the endpoint", async () => {
      preconditions.loggedInWithOAuthTheEndpointsRefuse();

      await run("list", "--space", SPACE);

      expect(process.exitCode).toBe(1);
      expect(stderrErrors()[0].error).toMatch(/not available with an OAuth login/);
      expect(stderrErrors()[0].error).toMatch(/personal access token/);
    });
  });

  describe("get", () => {
    it("should print an installed plugin by slug, with its settings", async () => {
      preconditions.hasInstalled(CUSTOM_PLUGIN, { region: "eu" });

      await run("get", "my-plugin", "--space", SPACE);

      expect(stdoutLines()).toEqual([
        expect.objectContaining({
          id: CUSTOM_PLUGIN.id,
          slug: "my-plugin",
          space_level_settings: { region: "eu" },
        }),
      ]);
      expect(stdoutLines()[0]).not.toHaveProperty("granted");
      expect(stdoutWrites.join("")).not.toContain(VENDOR_SESSION);
    });

    it("should print a field plugin assigned to the space", async () => {
      preconditions.hasFieldPlugins({
        id: 501,
        name: "color-picker",
        space_ids: [SPACE_ID],
        owner: "user",
        mine: true,
      });

      await run("get", "color-picker", "--type", "field", "--space", SPACE);

      expect(stdoutLines()).toEqual([
        expect.objectContaining({ type: "field", id: 501, owner: "user", space_ids: [SPACE_ID] }),
      ]);
      expect(stdoutLines()[0]).not.toHaveProperty("body");
    });

    it("should fail on a plugin the space hasn't installed", async () => {
      await run("get", "tasks", "--space", SPACE);

      expect(process.exitCode).toBe(1);
      expect(stderrErrors()[0].error).toMatch(/No plugin installed/);
    });
  });

  describe("install", () => {
    it("should install a plugin by slug", async () => {
      await run("install", "tasks", "--space", SPACE);

      expect(writesTo("/app_provisions")).toEqual([
        { method: "POST", path: "/app_provisions", body: { app_provision: { app_id: TASKS.id } } },
      ]);
      expect(stdoutLines()).toEqual([
        { id: TASKS.id, name: "tasks", type: "space", action: "install" },
      ]);
    });

    it("should fail on an installed plugin", async () => {
      preconditions.hasInstalled(TASKS);

      await run("install", "tasks", "--space", SPACE);

      expect(process.exitCode).toBe(1);
      expect(stderrErrors()[0].error).toMatch(/--if-not-exists/);
      expect(writesTo("/app_provisions")).toEqual([]);
    });

    it("should skip an installed plugin with --if-not-exists", async () => {
      preconditions.hasInstalled(TASKS);

      await run("install", "tasks", "--if-not-exists", "--space", SPACE);

      expect(process.exitCode).toBeUndefined();
      expect(stdoutLines()).toEqual([
        {
          id: TASKS.id,
          name: "tasks",
          type: "space",
          action: "skip",
          _skipped: true,
          _reason: "exists",
        },
      ]);
      expect(writesTo("/app_provisions")).toEqual([]);
    });

    it("should fail on a plugin nobody can install, without repeating the target", async () => {
      await run("install", "no-such-plugin", "--space", SPACE);

      expect(process.exitCode).toBe(1);
      expect(stderrErrors()[0].error).toMatch(/plugins list --available/);
      expect(stderrText()).not.toContain("no-such-plugin");
    });

    it("should install a lab plugin and leave its terms to the caller", async () => {
      await run("install", "ai_translation", "--space", SPACE);

      expect(stdoutLines()).toEqual([
        {
          id: AI_TRANSLATION.id,
          name: "ai_translation",
          type: "space",
          action: "install",
          _pending: ["accept_terms"],
        },
      ]);
      expect(writesTo("/disclaimers")).toEqual([]);
    });

    it("should accept a plugin's terms with --accept-terms", async () => {
      preconditions.stderrIsATerminal();

      await run("install", "ai_translation", "--accept-terms", "--space", SPACE);

      expect(writesTo("/disclaimers")).toEqual([
        {
          method: "POST",
          path: "/disclaimers",
          body: { space_id: SPACE_ID, disclaimer: "ai_terms" },
        },
      ]);
      expect(stdoutLines()[0]).not.toHaveProperty("_pending");
      expect(stderrText()).toMatch(/AI terms \(https:\/\/example\.com\/ai-terms\)/);
    });

    it("should install nothing when accepting the terms fails", async () => {
      server.use(
        http.post(`${MAPI}/disclaimers`, () =>
          HttpResponse.json({ error: "Internal Server Error" }, { status: 500 }),
        ),
      );

      await run("install", "ai_translation", "--accept-terms", "--space", SPACE);

      expect(process.exitCode).toBe(1);
      expect(writesTo("/app_provisions")).toEqual([]);
    });

    it("should name the terms a dry run would accept, without accepting them", async () => {
      preconditions.stderrIsATerminal();

      await run("install", "ai_translation", "--accept-terms", "--dry-run", "--space", SPACE);

      expect(api.writes).toEqual([]);
      expect(stderrText()).toMatch(/would accept.*AI terms/i);
    });

    it("should name a term shared by piped plugins once in a dry run", async () => {
      preconditions.stderrIsATerminal();
      api.lab.push({ ...AI_TRANSLATION, id: 10, slug: "ai_ideation", name: "AI ideation" });
      preconditions.stdinCarries(
        [{ slug: "ai_translation" }, { slug: "ai_ideation" }]
          .map((line) => JSON.stringify(line))
          .join("\n"),
      );

      await run("install", "--accept-terms", "--dry-run", "--space", SPACE, "-");

      expect(stderrText().match(/would accept/gi)).toHaveLength(1);
    });

    it("should leave terms the space accepted before alone", async () => {
      preconditions.spaceAcceptedTerms(AI_TRANSLATION);

      await run("install", "ai_translation", "--accept-terms", "--space", SPACE);

      expect(process.exitCode).toBeUndefined();
      expect(writesTo("/disclaimers")).toEqual([]);
      expect(stdoutLines()).toEqual([
        { id: AI_TRANSLATION.id, name: "ai_translation", type: "space", action: "install" },
      ]);
    });

    it("should not ask for terms the space accepted before", async () => {
      preconditions.spaceAcceptedTerms(AI_TRANSLATION);

      await run("install", "ai_translation", "--space", SPACE);

      expect(stdoutLines()[0]).not.toHaveProperty("_pending");
    });

    it("should say which steps are left for a plugin it skips", async () => {
      preconditions.hasInstalled(AI_TRANSLATION);

      await run("install", "ai_translation", "--if-not-exists", "--space", SPACE);

      expect(stdoutLines()).toEqual([
        {
          id: AI_TRANSLATION.id,
          name: "ai_translation",
          type: "space",
          action: "skip",
          _skipped: true,
          _reason: "exists",
          _pending: ["accept_terms"],
        },
      ]);
    });

    it("should say that a hosted plugin asks for access when first opened", async () => {
      await run("install", "my-plugin", "--space", SPACE);

      expect(stdoutLines()[0]._pending).toEqual(["grant_access"]);
    });

    it("should not ask again for access to a hosted plugin it skips", async () => {
      preconditions.hasInstalled(CUSTOM_PLUGIN);

      await run("install", "my-plugin", "--if-not-exists", "--space", SPACE);

      expect(stdoutLines()[0]).not.toHaveProperty("_pending");
    });

    it("should write nothing in a dry run", async () => {
      await run("install", "tasks", "--dry-run", "--space", SPACE);

      expect(api.writes).toEqual([]);
      expect(stdoutLines()).toEqual([
        { id: TASKS.id, name: "tasks", type: "space", action: "install", _dry_run: true },
      ]);
    });

    it("should assign a field plugin to the space by name, keeping its other spaces", async () => {
      preconditions.hasFieldPlugins({
        id: 501,
        name: "color-picker",
        space_ids: [OTHER_SPACE_ID],
        owner: "user",
        mine: true,
      });

      await run("install", "color-picker", "--type", "field", "--space", SPACE);

      expect(writesTo("/field_types/501")).toEqual([
        {
          method: "PUT",
          path: "/field_types/501",
          body: { field_type: { space_ids: [OTHER_SPACE_ID, SPACE_ID] } },
        },
      ]);
      expect(stdoutLines()).toEqual([
        { id: 501, name: "color-picker", type: "field", action: "install" },
      ]);
    });

    it("should assign an organization's field plugin through the organization", async () => {
      preconditions.hasFieldPlugins({
        id: 503,
        name: "org-picker",
        space_ids: [],
        owner: "org",
        mine: false,
      });

      await run("install", "503", "--type", "field", "--space", SPACE);

      expect(writesTo("/org_field_types/503")).toHaveLength(1);
    });

    it("should find an organization's field plugin by name", async () => {
      preconditions.hasFieldPlugins({
        id: 503,
        name: "org-picker",
        space_ids: [],
        owner: "org",
        mine: false,
      });

      await run("install", "org-picker", "--type", "field", "--space", SPACE);

      expect(process.exitCode).toBeUndefined();
      expect(writesTo("/org_field_types/503")).toHaveLength(1);
    });

    it("should say that only an admin can assign an organization's field plugin", async () => {
      preconditions.hasFieldPlugins({
        id: 503,
        name: "org-picker",
        space_ids: [],
        owner: "org",
        mine: false,
      });
      // What the API answers an organization member without the admin role.
      server.use(
        http.put(`${MAPI}/org_field_types/:id`, () =>
          HttpResponse.json({ error: "Forbidden" }, { status: 403 }),
        ),
      );

      await run("install", "org-picker", "--type", "field", "--space", SPACE);

      expect(process.exitCode).toBe(1);
      expect(stderrErrors()[0].error).toMatch(/owner/);
    });

    it("should say that only the owner can assign a field plugin the caller can't change", async () => {
      preconditions.hasFieldPlugins({
        id: 504,
        name: "public-picker",
        space_ids: [],
        owner: "user",
        mine: false,
        readOnly: true,
      });

      await run("install", "public-picker", "--type", "field", "--space", SPACE);

      expect(process.exitCode).toBe(1);
      expect(stderrErrors()[0].error).toMatch(/owner.*assigned when you install that plugin/);
      expect(stderrErrors()[0].error).not.toMatch(/uninstalled/);
    });

    it("should install the plugins another space's list printed", async () => {
      preconditions.hasInstalled(TASKS);
      preconditions.hasFieldPlugins({
        id: 501,
        name: "color-picker",
        space_ids: [],
        owner: "user",
        mine: true,
      });
      preconditions.stdinCarries(
        [
          { type: "space", id: TASKS.id, slug: "tasks" },
          { type: "space", id: SHARED_COMPONENTS.id, slug: "sharedspace" },
          { type: "field", id: 501, name: "color-picker", owner: "user" },
        ]
          .map((line) => JSON.stringify(line))
          .join("\n"),
      );

      await run("install", "--if-not-exists", "--space", SPACE, "-");

      expect(stdoutLines().map((line) => [line.name, line.action])).toEqual([
        ["tasks", "skip"],
        ["sharedspace", "install"],
        ["color-picker", "install"],
      ]);
    });
  });

  describe("update", () => {
    it("should merge --data into the plugin's space-level settings", async () => {
      preconditions.hasInstalled(CUSTOM_PLUGIN, { region: "eu", locale: "de" });

      await run(
        "update",
        "my-plugin",
        "--data",
        '{"space_level_settings":{"region":"us","locale":null}}',
        "--space",
        SPACE,
      );

      expect(writesTo(`/app_provisions/${CUSTOM_PLUGIN.id}`)).toEqual([
        {
          method: "PATCH",
          path: `/app_provisions/${CUSTOM_PLUGIN.id}`,
          body: { app_provision: { space_level_settings: { region: "us" } } },
        },
      ]);
      expect(stdoutLines()).toEqual([
        { id: CUSTOM_PLUGIN.id, name: "my-plugin", action: "update" },
      ]);
    });

    it("should clear the space-level settings with --unset", async () => {
      preconditions.hasInstalled(CUSTOM_PLUGIN, { region: "eu" });

      await run("update", "my-plugin", "--unset", "space_level_settings", "--space", SPACE);

      expect(process.exitCode).toBeUndefined();
      expect(writesTo(`/app_provisions/${CUSTOM_PLUGIN.id}`)).toEqual([
        {
          method: "PATCH",
          path: `/app_provisions/${CUSTOM_PLUGIN.id}`,
          body: { app_provision: { space_level_settings: {} } },
        },
      ]);
    });

    it("should refuse settings for a plugin without space-level settings", async () => {
      preconditions.hasInstalled(TASKS);

      await run("update", "tasks", "--set", 'space_level_settings={"a":1}', "--space", SPACE);

      expect(process.exitCode).toBe(1);
      expect(stderrErrors()[0].error).toMatch(/no space-level settings/);
      expect(api.writes).toEqual([]);
    });
  });

  describe("uninstall", () => {
    it("should fail before any request without --yes when nobody can answer a prompt", async () => {
      preconditions.hasInstalled(TASKS);

      await run("uninstall", "tasks", "--space", SPACE);

      expect(process.exitCode).toBe(2);
      expect(api.writes).toEqual([]);
    });

    it("should name what uninstalling resets in the prompt", async () => {
      preconditions.hasInstalled(SHARED_COMPONENTS);
      preconditions.stdinIsATerminal();
      preconditions.stderrIsATerminal();
      vi.mocked(confirm).mockResolvedValue(true);

      await run("uninstall", "sharedspace", "--space", SPACE);

      expect(vi.mocked(confirm).mock.calls[0][0].message).toMatch(/parent space/);
      expect(writesTo(`/app_provisions/${SHARED_COMPONENTS.id}`)).toEqual([
        { method: "DELETE", path: `/app_provisions/${SHARED_COMPONENTS.id}` },
      ]);
    });

    it("should write nothing when the prompt is declined", async () => {
      preconditions.hasInstalled(TASKS);
      preconditions.stdinIsATerminal();
      preconditions.stderrIsATerminal();
      vi.mocked(confirm).mockResolvedValue(false);

      await run("uninstall", "tasks", "--space", SPACE);

      expect(api.writes).toEqual([]);
      expect(process.exitCode).toBeUndefined();
    });

    it("should uninstall a plugin with --yes", async () => {
      preconditions.hasInstalled(TASKS);

      await run("uninstall", "tasks", "--yes", "--space", SPACE);

      expect(api.installed.size).toBe(0);
      expect(stdoutLines()).toEqual([
        { id: TASKS.id, name: "tasks", type: "space", action: "uninstall" },
      ]);
    });

    it("should fail on a plugin the space hasn't installed", async () => {
      await run("uninstall", "tasks", "--yes", "--space", SPACE);

      expect(process.exitCode).toBe(1);
      expect(stderrErrors()[0].error).toMatch(/No plugin installed.*--if-exists/);
    });

    it("should name --if-exists for a field plugin the space doesn't have", async () => {
      preconditions.hasFieldPlugins({
        id: 501,
        name: "color-picker",
        space_ids: [OTHER_SPACE_ID],
        owner: "user",
        mine: true,
      });

      await run("uninstall", "color-picker", "--type", "field", "--yes", "--space", SPACE);

      expect(process.exitCode).toBe(1);
      expect(stderrErrors()[0].error).toMatch(/No field plugin assigned.*--if-exists/);
    });

    it("should not skip a field plugin the caller can't change with --if-exists", async () => {
      preconditions.hasFieldPlugins({
        id: 504,
        name: "public-picker",
        space_ids: [SPACE_ID],
        owner: "user",
        mine: false,
        readOnly: true,
      });

      await run(
        "uninstall",
        "public-picker",
        "--type",
        "field",
        "--yes",
        "--if-exists",
        "--space",
        SPACE,
      );

      expect(process.exitCode).toBe(1);
      expect(stderrErrors()[0].error).toMatch(
        /owner.*leaves the space when that plugin is uninstalled/,
      );
    });

    it("should skip a plugin the space hasn't installed with --if-exists", async () => {
      await run("uninstall", "1", "--yes", "--if-exists", "--space", SPACE);

      expect(process.exitCode).toBeUndefined();
      expect(stdoutLines()).toEqual([
        { id: 1, name: null, type: "space", action: "skip", _skipped: true, _reason: "not_found" },
      ]);
    });

    it("should remove a field plugin from the space only", async () => {
      preconditions.hasFieldPlugins({
        id: 501,
        name: "color-picker",
        space_ids: [OTHER_SPACE_ID, SPACE_ID],
        owner: "user",
        mine: true,
      });

      await run("uninstall", "color-picker", "--type", "field", "--yes", "--space", SPACE);

      expect(writesTo("/field_types/501")).toEqual([
        {
          method: "PUT",
          path: "/field_types/501",
          body: { field_type: { space_ids: [OTHER_SPACE_ID] } },
        },
      ]);
    });

    it("should remove the field plugins an install printed, without --type", async () => {
      preconditions.hasFieldPlugins({
        id: 501,
        name: "color-picker",
        space_ids: [OTHER_SPACE_ID],
        owner: "user",
        mine: true,
      });
      await run("install", "color-picker", "--type", "field", "--space", SPACE);
      preconditions.stdinCarries(stdoutWrites.splice(0).join(""));

      await run("uninstall", "--yes", "--space", SPACE, "-");

      expect(process.exitCode).toBeUndefined();
      expect(writesTo("/field_types/501").at(-1)).toEqual({
        method: "PUT",
        path: "/field_types/501",
        body: { field_type: { space_ids: [OTHER_SPACE_ID] } },
      });
    });

    it("should uninstall piped plugins once each", async () => {
      preconditions.hasInstalled(TASKS);
      preconditions.stdinCarries(
        [{ id: TASKS.id, slug: "tasks" }, { slug: "tasks" }]
          .map((line) => JSON.stringify(line))
          .join("\n"),
      );

      await run("uninstall", "--yes", "--if-exists", "--space", SPACE, "-");

      expect(writesTo(`/app_provisions/${TASKS.id}`)).toHaveLength(1);
      expect(stdoutLines().map((line) => line.action)).toEqual(["uninstall", "skip"]);
    });
  });
});
