import { Readable } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { confirm } from "@inquirer/prompts";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { vol } from "memfs";
import { resetLogger } from "../../lib/logger/logger";
import { resetReporter } from "../../lib/reporter/reporter";
import { getStdinTarget } from "../../lib/ui/stream-target";
import { getReport } from "../__tests__/helpers";
import "./index";
import { storiesCommand } from "./command";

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
const BASE = `https://mapi.storyblok.com/v1/spaces/${SPACE}`;

interface FakeStory {
  id: number;
  uuid: string;
  name: string;
  slug: string;
  full_slug: string;
  is_folder: boolean;
  parent_id: number;
  content: Record<string, unknown>;
  published: boolean;
  unpublished_changes: boolean;
  translated_stories: {
    lang: string;
    published_at: string | null;
    first_published_at: string | null;
    unpublished_changes: boolean;
  }[];
  release_ids?: number[];
  tag_list?: string[];
  publish_at?: string | null;
  updated_at: string;
  deleted_at?: string;
}

let nextId = 1;

function makeStory(overrides: Partial<FakeStory> = {}): FakeStory {
  const id = overrides.id ?? nextId++;
  const slug = overrides.slug ?? `story-${id}`;
  return {
    id,
    uuid: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
    name: `Story ${id}`,
    slug,
    full_slug: slug,
    is_folder: false,
    parent_id: 0,
    content: { _uid: `uid-${id}`, component: "page", title: "Hello" },
    published: false,
    unpublished_changes: false,
    translated_stories: [],
    updated_at: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

/**
 * A space's stories behind the Management API: a listing leaves out `content`,
 * and a space that doesn't answer fails every request in it.
 */
const api = {
  stories: [] as FakeStory[],
  spaceStatus: 200,
  requests: [] as string[],
  /** Each write as the API received it. */
  writes: [] as { id: number; query: Record<string, string>; story: Record<string, unknown> }[],
  /** Someone else saves this story between the CLI's fetch and its write. */
  editedDuringRun: undefined as number | undefined,
  writeCount: 0,
  /** The IDs of each `DELETE` request, in order. */
  deletes: [] as number[],
  /** In the trash: what the space's deletes removed. */
  trash: [] as FakeStory[],
  /** Each create as the API received it. */
  creates: [] as { query: Record<string, string>; story: Record<string, unknown> }[],
  /** The API saves a created story, then refuses to publish it. */
  publishRefused: false,
};

/** A story and every story under it, by `parent_id`, as the API deletes a folder. */
function withSubtree(story: FakeStory): FakeStory[] {
  return [
    story,
    ...api.stories.filter((child) => child.parent_id === story.id).flatMap(withSubtree),
  ];
}

/** The space's blocks: `page` and `teaser`. */
const COMPONENTS = [
  {
    name: "page",
    schema: {
      title: { type: "text" },
      price: { type: "number" },
      featured: { type: "boolean" },
      body: { type: "bloks" },
      legacy: { type: "text" },
    },
  },
  {
    name: "teaser",
    schema: { headline: { type: "text" }, count: { type: "number" }, featured: { type: "text" } },
  },
];

const spaceError = () =>
  api.spaceStatus === 200
    ? undefined
    : HttpResponse.json({ error: "Nope" }, { status: api.spaceStatus });

// Requires a name, a slug free in the space and, for a story, `content.component`;
// saves before it publishes. Answers as the Management API does.
const createStory = http.post(`${BASE}/stories`, async ({ request }) => {
  const error = spaceError();
  if (error) {
    return error;
  }
  const query = Object.fromEntries(new URL(request.url).searchParams);
  const { story: body } = (await request.json()) as { story: Record<string, unknown> };
  api.creates.push({ query, story: body });
  const parent = api.stories.find((story) => story.id === body.parent_id);
  // A start page's full slug is its folder's, with a trailing slash.
  const slug = body.is_startpage ? "" : String(body.slug);
  const fullSlug = parent ? `${parent.full_slug}/${slug}` : slug;
  if (!body.name) {
    return HttpResponse.json({ name: ["can't be blank"] }, { status: 422 });
  }
  if (api.stories.some((story) => story.full_slug === fullSlug)) {
    return HttpResponse.json({ slug: [`Slug \`${fullSlug}\` already taken`] }, { status: 422 });
  }
  const content = body.content as Record<string, unknown> | undefined;
  if (!body.is_folder && !content?.component) {
    return HttpResponse.json({ error: "Root component can't be empty" }, { status: 422 });
  }
  const story = makeStory({
    name: String(body.name),
    slug: String(body.slug),
    full_slug: fullSlug,
    is_folder: body.is_folder === true,
    parent_id: parent?.id ?? 0,
    content: content ?? {},
    updated_at: "2026-12-04T10:00:00.000Z",
  });
  api.stories.push(story);
  if (query.publish && api.publishRefused) {
    return HttpResponse.json({ error: "Publishing is not allowed" }, { status: 403 });
  }
  return HttpResponse.json({ story }, { status: 201 });
});

const server = setupServer(
  createStory,
  http.get(
    BASE,
    () =>
      spaceError() ??
      HttpResponse.json({
        space: {
          id: Number(SPACE),
          name: "QA",
          languages: [
            { code: "de", name: "German" },
            { code: "fr", name: "French" },
          ],
        },
      }),
  ),
  http.get(`${BASE}/stories`, ({ request }) => {
    const error = spaceError();
    if (error) {
      return error;
    }
    const query = new URL(request.url).searchParams;
    const slug = query.get("with_slug");
    const uuids = query.get("by_uuids")?.split(",");
    const startsWith = query.get("starts_with");
    // Stories whose content holds a searched uuid, other than the searched ones.
    const referenced = query.get("reference_search")?.split(",");
    const references = (story: FakeStory) => {
      const matches = (uuid: string) => JSON.stringify(story.content).includes(uuid);
      return query.get("reference_search_mode") === "any"
        ? referenced?.some(matches)
        : referenced?.every(matches);
    };
    const all = api.stories
      .filter((story) => slug === null || story.full_slug === slug)
      .filter((story) => uuids === undefined || uuids.includes(story.uuid))
      .filter((story) => startsWith === null || story.full_slug.startsWith(startsWith))
      .filter(
        (story) =>
          referenced === undefined || (!referenced.includes(story.uuid) && references(story)),
      )
      .map(({ content: _content, ...listed }) => listed);
    const perPage = Number(query.get("per_page") ?? 25);
    const page = Number(query.get("page") ?? 1);
    const stories = all.slice((page - 1) * perPage, page * perPage);
    return HttpResponse.json({ stories }, { headers: { total: String(all.length) } });
  }),
  http.get(`${BASE}/stories/:id`, ({ params }) => {
    const error = spaceError();
    if (error) {
      return error;
    }
    // A story in the trash still answers by ID.
    const story = [...api.stories, ...api.trash].find(
      (candidate) => candidate.id === Number(params.id),
    );
    return story
      ? HttpResponse.json({ story })
      : HttpResponse.json({ error: "Not found" }, { status: 404 });
  }),
  http.get(
    `${BASE}/components`,
    () => spaceError() ?? HttpResponse.json({ components: COMPONENTS }),
  ),
  http.delete(`${BASE}/stories/:id`, ({ params }) => {
    const story = api.stories.find((candidate) => candidate.id === Number(params.id));
    if (!story) {
      return HttpResponse.json({ error: "Not found" }, { status: 404 });
    }
    api.deletes.push(story.id);
    const removed = withSubtree(story);
    const deletedAt = "2026-12-04T10:00:00.000Z";
    api.trash.push(...removed.map((trashed) => ({ ...trashed, deleted_at: deletedAt })));
    // The deleted story itself, not its subtree, gets a new `updated_at`.
    api.trash.find((trashed) => trashed.id === story.id)!.updated_at = deletedAt;
    api.stories = api.stories.filter((candidate) => !removed.includes(candidate));
    return HttpResponse.json({ story });
  }),
  // Keeps the fields the body leaves out, replaces `content` whole, and refuses a
  // story whose `updated_at` is not the one sent, unless `force_update`.
  http.put(`${BASE}/stories/:id`, async ({ request, params }) => {
    const query = Object.fromEntries(new URL(request.url).searchParams);
    const { story: body } = (await request.json()) as { story: Record<string, unknown> };
    const story = api.stories.find((candidate) => candidate.id === Number(params.id));
    if (!story) {
      return HttpResponse.json({ error: "Not found" }, { status: 404 });
    }
    if (api.editedDuringRun === story.id) {
      story.updated_at = "2026-12-02T08:00:00.000Z";
    }
    if (!query.force_update && body.updated_at !== story.updated_at) {
      return HttpResponse.json({ conflict: true, story: "has been changed" }, { status: 422 });
    }
    api.writes.push({ id: story.id, query, story: body });
    api.writeCount += 1;
    const { updated_at: _sent, ...fields } = body;
    Object.assign(story, fields, {
      updated_at: `2026-12-03T10:00:0${api.writeCount}.000Z`,
    });
    return HttpResponse.json({ story });
  }),
);

const cleanups: (() => void)[] = [];

function setTTY(stream: NodeJS.WriteStream, value: boolean) {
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
  hasStories(...overrides: Partial<FakeStory>[]) {
    const stories = overrides.map((override) => makeStory(override));
    api.stories.push(...stories);
    return stories;
  },
  /** stdout is a terminal that no pager runs on, so the view is printed directly. */
  stdoutIsATerminal() {
    vi.stubEnv("TERM", "dumb");
    setTTY(process.stdout, true);
  },
  spaceAnswers(status: number) {
    api.spaceStatus = status;
  },
  /** stdin is a pipe carrying `text`, as in `… | storyblok stories update -`. */
  stdinCarries(text: string) {
    vi.mocked(getStdinTarget).mockReturnValue("pipe");
    const original = Object.getOwnPropertyDescriptor(process, "stdin");
    Object.defineProperty(process, "stdin", {
      value: Readable.from([text]),
      configurable: true,
    });
    cleanups.push(() => {
      if (original) {
        Object.defineProperty(process, "stdin", original);
      }
    });
  },
  /** stdin carries these stories as JSONL, as `stories find` prints them. */
  stdinCarriesStories(...lines: object[]) {
    preconditions.stdinCarries(lines.map((line) => JSON.stringify(line)).join("\n"));
  },
  /** Someone is at a terminal to answer the prompt, and answers `answer`. */
  personAtTheTerminalAnswers(answer: boolean) {
    setTTY(process.stderr, true);
    vi.mocked(confirm).mockResolvedValue(answer);
  },
  /** A folder at `full_slug`, and stories in it, each `{ slug }` relative to the folder. */
  hasFolder(fullSlug: string, ...children: Partial<FakeStory>[]) {
    const [folder] = preconditions.hasStories({
      slug: fullSlug.split("/").at(-1),
      full_slug: fullSlug,
      is_folder: true,
    });
    const stories = preconditions.hasStories(
      ...children.map((child) => ({
        parent_id: folder.id,
        full_slug: `${fullSlug}/${child.slug}`,
        ...child,
      })),
    );
    return [folder, ...stories];
  },
  storyIsEditedDuringTheRun(story: FakeStory) {
    api.editedDuringRun = story.id;
  },
};

const stdoutWrites: string[] = [];

const stdoutText = () => stripVTControlCharacters(stdoutWrites.join(""));

const stdoutJson = () => JSON.parse(stdoutText());

function stderrErrors(): Record<string, unknown>[] {
  return vi
    .mocked(console.error)
    .mock.calls.map((args) => args.map(String).join(" "))
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line));
}

function run(...args: string[]) {
  return storiesCommand.parseAsync(["node", "test", ...args]);
}

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(() => {
  resetLogger();
  resetReporter();
  nextId = 1;
  api.stories = [];
  api.spaceStatus = 200;
  api.requests = [];
  api.writes = [];
  api.editedDuringRun = undefined;
  api.writeCount = 0;
  api.deletes = [];
  api.trash = [];
  api.creates = [];
  api.publishRefused = false;
  vi.mocked(confirm).mockReset();
  vol.reset();
  vi.mocked(getStdinTarget).mockReturnValue("terminal");
  stdoutWrites.length = 0;
  process.exitCode = undefined;
  server.events.on("request:start", ({ request }) => {
    const url = new URL(request.url);
    api.requests.push(`${url.pathname}${url.search}`);
  });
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
  server.events.removeAllListeners();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  server.resetHandlers();
  process.exitCode = undefined;
});
afterAll(() => server.close());

describe("stories get", () => {
  it("should print a story by full slug, with its content", async () => {
    const [, story] = preconditions.hasStories(
      { slug: "blog", full_slug: "blog", is_folder: true },
      { slug: "hello", full_slug: "blog/hello" },
    );

    await run("get", "blog/hello", "--space", SPACE);

    expect(stdoutJson()).toEqual(story);
    expect(api.requests).toEqual([
      `/v1/spaces/${SPACE}/stories?with_slug=blog%2Fhello`,
      `/v1/spaces/${SPACE}/stories/${story.id}`,
    ]);
  });

  it("should print a story by uuid", async () => {
    const [, story] = preconditions.hasStories({}, {});

    await run("get", story.uuid, "--space", SPACE);

    expect(stdoutJson().id).toBe(story.id);
    expect(api.requests).toContain(`/v1/spaces/${SPACE}/stories?by_uuids=${story.uuid}`);
  });

  it("should print a story by uuid in uppercase", async () => {
    const [story] = preconditions.hasStories({ uuid: "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d" });

    await run("get", story.uuid.toUpperCase(), "--space", SPACE);

    expect(stdoutJson().id).toBe(story.id);
  });

  it("should print a story by ID", async () => {
    const [, story] = preconditions.hasStories({}, {});

    await run("get", String(story.id), "--space", SPACE);

    expect(stdoutJson().id).toBe(story.id);
  });

  it("should find a top-level story whose full slug is all digits", async () => {
    const [story] = preconditions.hasStories({ id: 7, slug: "2026" });

    await run("get", "2026", "--space", SPACE);

    expect(stdoutJson().id).toBe(story.id);
  });

  it("should fail on an all-digit target that is one story's ID and another's full slug, listing both", async () => {
    const [byId, bySlug] = preconditions.hasStories({ id: 2026 }, { id: 8, slug: "2026" });

    await run("get", "2026", "--space", SPACE);

    expect(process.exitCode).toBe(1);
    expect(stderrErrors()).toEqual([
      {
        error: `2 stories match: one by ID, one by full slug. Target one by uuid: ${byId.uuid} (ID 2026), ${bySlug.uuid} (ID 8).`,
      },
    ]);
    expect(stdoutWrites).toEqual([]);
  });

  it("should print the story when its ID and full slug are the same number", async () => {
    preconditions.hasStories({ id: 2026, slug: "2026" });

    await run("get", "2026", "--space", SPACE);

    expect(stdoutJson().id).toBe(2026);
  });

  it.each(["blog/missing", "99", "00000000-0000-4000-8000-000000000099"])(
    "should fail with exit 1 when no story matches %s",
    async (target) => {
      preconditions.hasStories({});

      await run("get", target, "--space", SPACE);

      expect(process.exitCode).toBe(1);
      expect(stderrErrors()).toEqual([
        { error: "No story matches the given ID, uuid, or full slug." },
      ]);
    },
  );

  it("should fail as the token when the space rejects it", async () => {
    preconditions.spaceAnswers(403);

    await run("get", "blog/hello", "--space", SPACE);

    expect(process.exitCode).toBe(1);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({
        error: "The access token has no permission for this space or action.",
        status: 403,
      }),
    ]);
    expect(api.requests).toEqual([`/v1/spaces/${SPACE}/stories?with_slug=blog%2Fhello`]);
  });

  it("should fail as the token when only the space read rejects it", async () => {
    server.use(http.get(BASE, () => HttpResponse.json({ error: "Nope" }, { status: 403 })));

    await run("get", "blog/missing", "--space", SPACE);

    expect(process.exitCode).toBe(1);
    expect(stderrErrors()).toEqual([expect.objectContaining({ status: 403 })]);
  });

  it("should fail as the space when the space is missing", async () => {
    preconditions.spaceAnswers(404);

    await run("get", "blog/hello", "--space", SPACE);

    expect(process.exitCode).toBe(1);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({
        error: "No space has this ID, or the access token cannot see it.",
        status: 404,
      }),
    ]);
  });

  it("should fail on a story in the trash, which the API still returns by ID", async () => {
    api.trash.push(makeStory({ deleted_at: "2026-12-04T10:00:00.000Z" }));

    await run("get", String(api.trash[0].id), "--space", SPACE);

    expect(process.exitCode).toBe(1);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({ error: "No story matches the given ID, uuid, or full slug." }),
    ]);
  });

  it("should exit 2 without a target", async () => {
    await run("get", "--space", SPACE).catch(() => {});

    expect(process.exitCode).toBe(2);
    expect(stderrErrors()).toEqual([{ error: "missing required argument 'story'" }]);
  });

  it("should print the story as one JSON object when piped", async () => {
    preconditions.hasStories({ id: 42, slug: "hello", full_slug: "blog/hello" });

    await run("get", "42", "--space", SPACE);

    expect(stdoutText()).toMatchSnapshot();
  });

  it("should print the story's fields and its content on a terminal", async () => {
    preconditions.hasStories({
      id: 42,
      name: "Hello",
      slug: "hello",
      full_slug: "blog/hello",
      published: true,
      unpublished_changes: true,
      translated_stories: [
        {
          lang: "de",
          published_at: "2026-12-01T09:00:00.000Z",
          first_published_at: "2026-12-01T09:00:00.000Z",
          unpublished_changes: false,
        },
        { lang: "fr", published_at: null, first_published_at: null, unpublished_changes: true },
      ],
    });
    preconditions.stdoutIsATerminal();

    await run("get", "blog/hello", "--space", SPACE);

    expect(stdoutText()).toMatchSnapshot();
  });

  it("should leave a folder's content out on a terminal", async () => {
    preconditions.hasStories({
      slug: "blog",
      is_folder: true,
      content: { body: [], component: "page" },
    });
    preconditions.stdoutIsATerminal();

    await run("get", "blog", "--space", SPACE);

    expect(stdoutText()).toContain("folder");
    expect(stdoutText()).not.toContain("content");
    expect(stdoutText()).not.toContain("status");
  });

  it("should show control characters in content as a replacement character on a terminal", async () => {
    preconditions.hasStories({
      slug: "hello",
      content: { component: "page", title: "Hello \u202e world \u009b31m" },
    });
    preconditions.stdoutIsATerminal();

    await run("get", "hello", "--space", SPACE);

    expect(stdoutText()).toContain('"title": "Hello \uFFFD world \uFFFD31m"');
  });

  it("should list get among the stories commands in help", async () => {
    await run("--help").catch(() => {});

    expect(stdoutText()).toMatchSnapshot();
  });

  it("should show examples and the docs page in the help of get", async () => {
    await run("get", "--help").catch(() => {});

    expect(stdoutText()).toMatchSnapshot();
    expect(
      stdoutText()
        .split("\n")
        .filter((line) => line.length > 80),
    ).toEqual([]);
  });
});

describe("stories update", () => {
  const STORIES = `/v1/spaces/${SPACE}/stories`;
  const writtenStory = () => api.writes.map(({ story }) => story);
  const resultLines = () =>
    stdoutText()
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));

  it("should set, unset and merge fields of one story, keeping the content it doesn't name", async () => {
    const [story] = preconditions.hasStories({
      slug: "home",
      content: { _uid: "u1", component: "page", title: "Hi", legacy: "old", price: 1 },
    });
    const fetchedAt = story.updated_at;

    await run(
      "update",
      "home",
      "--space",
      SPACE,
      "--set",
      "name=Home",
      "--unset",
      "content.legacy",
      "--data",
      '{"content":{"price":2},"tag_list":["a"]}',
    );

    expect(process.exitCode).toBeFalsy();
    expect(writtenStory()).toEqual([
      {
        name: "Home",
        tag_list: ["a"],
        content: { _uid: "u1", component: "page", title: "Hi", price: 2 },
        updated_at: fetchedAt,
      },
    ]);
  });

  it("should update a story from one piped line, sending only what differs", async () => {
    const [story] = preconditions.hasStories({});
    const line = { ...story, name: "Renamed", content: { ...story.content, title: "Changed" } };
    preconditions.stdinCarriesStories(line);

    await run("update", "--space", SPACE, "-");

    expect(writtenStory()).toEqual([
      {
        name: "Renamed",
        content: line.content,
        updated_at: line.updated_at,
      },
    ]);
  });

  it.each([
    ["price=10", "10"],
    ["title=10", "10"],
    ["featured=true", true],
    ["featured__i18n__de=false", false],
    ["body.0.headline=true", "true"],
    ["body.0.count=3", "3"],
  ])("should type --set content.%s by the block's field", async (assignment, value) => {
    const [story] = preconditions.hasStories({
      content: {
        _uid: "u1",
        component: "page",
        title: "Hi",
        body: [{ _uid: "u2", component: "teaser", headline: "x", count: 1 }],
      },
    });

    await run("update", String(story.id), "--space", SPACE, "--set", `content.${assignment}`);

    const [path] = assignment.split("=");
    const written = writtenStory()[0].content as Record<string, unknown>;
    const at = path
      .split(".")
      .reduce<unknown>((parent, key) => (parent as Record<string, unknown>)[key], written);
    expect(at).toEqual(value);
  });

  it("should fail with exit 2 when --set gives a number field something else", async () => {
    const [story] = preconditions.hasStories({});

    await run("update", String(story.id), "--space", SPACE, "--set", "content.price=ten");

    expect(process.exitCode).toBe(2);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({
        error: '--set: "content.price" takes a decimal number, such as 10 or -0.5.',
      }),
    ]);
    expect(api.writes).toEqual([]);
  });

  it("should fail with exit 2 on a path after a field that isn't JSON", async () => {
    await run("update", "home", "--space", SPACE, "--set", "name.first=x");

    expect(process.exitCode).toBe(2);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({ error: '--set: "name" is not a JSON field, so it takes no path.' }),
    ]);
  });

  it("should remove an array element with --unset, and show the shift in _diff on a dry run", async () => {
    const body = [
      { _uid: "u2", component: "teaser", headline: "a" },
      { _uid: "u3", component: "teaser", headline: "b" },
    ];
    const [story] = preconditions.hasStories({
      slug: "home",
      content: { _uid: "u1", component: "page", body },
    });
    const fetchedAt = story.updated_at;

    await run("update", "home", "--space", SPACE, "--dry-run", "--unset", "content.body.0");

    expect(api.writes).toEqual([]);
    expect(resultLines()).toEqual([
      expect.objectContaining({
        _dry_run: true,
        _diff: {
          "content.body.0._uid": { from: "u2", to: "u3" },
          "content.body.0.headline": { from: "a", to: "b" },
          "content.body.1": { from: body[1], to: null },
        },
      }),
    ]);

    stdoutWrites.length = 0;
    await run("update", "home", "--space", SPACE, "--unset", "content.body.0");

    expect(process.exitCode).toBeFalsy();
    expect(writtenStory()).toEqual([
      {
        content: { _uid: "u1", component: "page", body: [body[1]] },
        updated_at: fetchedAt,
      },
    ]);
  });

  it("should fail a story that lacks a --set path's parent, naming the path", async () => {
    preconditions.hasStories({ slug: "home" });

    await run("update", "home", "--space", SPACE, "--set", "content.body.0.headline=x");

    expect(process.exitCode).toBe(1);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({ error: '--set: the record has no "content.body.0.headline".' }),
    ]);
    expect(api.writes).toEqual([]);
  });

  it.each([
    [
      ["--set", "content={}", "--set", "content.title=x"],
      '"content" is given both whole and as the path "content.title".',
    ],
    [
      ["--set", "content.title=a", "--set", "content.title=b"],
      '"content.title" is given more than once.',
    ],
  ])("should fail with exit 2 before any request on %j", async (flags, error) => {
    await run("update", "home", "--space", SPACE, ...flags);

    expect(process.exitCode).toBe(2);
    expect(stderrErrors()).toEqual([expect.objectContaining({ error })]);
    expect(api.requests).toEqual([]);
  });

  it.each(["abc", "0"])(
    "should fail with exit 2 before any request on --release %s",
    async (release) => {
      await run(
        "update",
        "home",
        "--space",
        SPACE,
        "--set",
        "name=Home",
        "--release",
        release,
      ).catch(() => {});

      expect(process.exitCode).toBe(2);
      expect(stderrErrors()).toEqual([
        expect.objectContaining({
          error: expect.stringContaining("Pass the numeric ID of a release."),
        }),
      ]);
      expect(api.requests).toEqual([]);
    },
  );

  it("should rename a story whose content doesn't fit the space's blocks, leaving the content alone", async () => {
    const [story] = preconditions.hasStories({
      slug: "home",
      content: { _uid: "u1", component: "page", subtitle: "drift" },
    });
    const fetchedAt = story.updated_at;

    await run("update", "home", "--space", SPACE, "--set", "name=Home");

    expect(process.exitCode).toBeFalsy();
    expect(writtenStory()).toEqual([{ name: "Home", updated_at: fetchedAt }]);
  });

  it.each([
    [{ name: "A" }, "The record has none of id, uuid, full_slug."],
    [{ id: "1", name: "A" }, '"id" takes a number.'],
  ])("should fail the piped line %j, going on with the next", async (bad, error) => {
    const [story] = preconditions.hasStories({});
    preconditions.stdinCarriesStories(bad, { id: story.id, name: "B" });

    await run("update", "--space", SPACE, "-");

    expect(process.exitCode).toBe(1);
    expect(stderrErrors()).toEqual([expect.objectContaining({ error, line: 1 })]);
    expect(api.writes.map(({ id, story: written }) => [id, written.name])).toEqual([
      [story.id, "B"],
    ]);
  });

  it("should skip an unchanged story under --publish without writing, so it isn't published", async () => {
    const [story] = preconditions.hasStories({ slug: "home" });

    await run("update", "home", "--space", SPACE, "--set", `name=${story.name}`, "--publish");

    expect(process.exitCode).toBeFalsy();
    expect(api.writes).toEqual([]);
    expect(resultLines()).toEqual([
      expect.objectContaining({ id: story.id, action: "skip", _reason: "unchanged" }),
    ]);
  });

  it("should show each piped line's changes in _diff on a dry run, writing nothing", async () => {
    const [a, b] = preconditions.hasStories({}, {});
    preconditions.stdinCarriesStories(
      { id: a.id, name: "A" },
      { id: b.id, content: { ...b.content, title: "B" } },
    );

    await run("update", "--space", SPACE, "--dry-run", "-");

    expect(process.exitCode).toBeFalsy();
    expect(api.writes).toEqual([]);
    expect(resultLines()).toEqual([
      expect.objectContaining({
        id: a.id,
        action: "update",
        _dry_run: true,
        _diff: { name: { from: a.name, to: "A" } },
      }),
      expect.objectContaining({
        id: b.id,
        action: "update",
        _dry_run: true,
        _diff: { "content.title": { from: "Hello", to: "B" } },
      }),
    ]);
  });

  it("should write only the piped stories that change, skipping the rest as unchanged", async () => {
    const [same, changed] = preconditions.hasStories({}, {});
    preconditions.stdinCarriesStories(same, { ...changed, name: "New" });

    await run("update", "--space", SPACE, "-");

    expect(api.writes.map(({ id }) => id)).toEqual([changed.id]);
    expect(resultLines()).toEqual([
      {
        id: same.id,
        uuid: same.uuid,
        full_slug: same.full_slug,
        name: same.name,
        is_folder: false,
        updated_at: same.updated_at,
        action: "skip",
        _skipped: true,
        _reason: "unchanged",
      },
      {
        id: changed.id,
        uuid: changed.uuid,
        full_slug: changed.full_slug,
        name: "New",
        is_folder: false,
        updated_at: "2026-12-03T10:00:01.000Z",
        action: "update",
      },
    ]);
  });

  it("should find piped lines by uuid and by full slug when they have no id", async () => {
    const [byUuid, bySlug] = preconditions.hasStories({}, { slug: "2026" });
    preconditions.hasStories({ id: 2026 });
    preconditions.stdinCarriesStories(
      { uuid: byUuid.uuid, name: "A" },
      { full_slug: "2026", name: "B" },
    );

    await run("update", "--space", SPACE, "-");

    expect(api.writes.map(({ id, story }) => [id, story.name])).toEqual([
      [byUuid.id, "A"],
      [bySlug.id, "B"],
    ]);
  });

  it("should refuse a stale line, and write it with force_update under --force", async () => {
    const [story] = preconditions.hasStories({});
    const stale = { ...story, name: "New", updated_at: "2026-11-01T10:00:00.000Z" };
    preconditions.stdinCarriesStories(stale);

    await run("update", "--space", SPACE, "-");

    expect(process.exitCode).toBe(1);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({
        error: expect.stringContaining("The story changed since this record was read"),
        line: 1,
        id: story.id,
      }),
    ]);
    expect(api.writes).toEqual([]);

    process.exitCode = undefined;
    preconditions.stdinCarriesStories(stale);
    await run("update", "--space", SPACE, "--force", "-");

    expect(process.exitCode).toBeFalsy();
    expect(api.writes).toEqual([expect.objectContaining({ query: { force_update: "true" } })]);
  });

  it("should fail a story edited between its fetch and its write, through the API's check", async () => {
    const [story] = preconditions.hasStories({ slug: "home" });
    preconditions.storyIsEditedDuringTheRun(story);

    await run("update", "home", "--space", SPACE, "--set", "name=Home");

    expect(process.exitCode).toBe(1);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({
        error: "The story changed after this run fetched it. Get the story again, then update it.",
        status: 422,
      }),
    ]);
    expect(api.writes).toEqual([]);
  });

  it("should fail a story whose content doesn't fit the space's blocks, naming the field", async () => {
    const [story] = preconditions.hasStories({});
    preconditions.stdinCarriesStories({
      ...story,
      content: { ...story.content, subtitle: "x", body: [{ component: "hero" }] },
    });

    await run("update", "--space", SPACE, "-");

    expect(process.exitCode).toBe(1);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({
        error:
          'The content doesn\'t fit the space\'s blocks: the space has no block "hero"; "page" has no field "subtitle".',
      }),
    ]);
    expect(api.writes).toEqual([]);
  });

  it("should change a story that already has a field its block lacks, failing only on what the write adds", async () => {
    const [a, b] = preconditions.hasStories(
      { content: { component: "page", title: "Hello", subtitle: "old" } },
      { content: { component: "page", title: "Hello", subtitle: "old" } },
    );
    preconditions.stdinCarriesStories(
      { id: a.id, content: { ...a.content, title: "Hi" } },
      { id: b.id, content: { ...b.content, title: "Hi", summary: "new" } },
    );

    await run("update", "--space", SPACE, "-");

    expect(process.exitCode).toBe(1);
    expect(api.writes.map(({ id }) => id)).toEqual([a.id]);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({
        error: 'The content doesn\'t fit the space\'s blocks: "page" has no field "summary".',
        line: 2,
      }),
    ]);
  });

  it("should list the space's blocks once per run", async () => {
    const [a, b] = preconditions.hasStories({}, {});
    preconditions.stdinCarriesStories(
      { id: a.id, content: { ...a.content, title: "A" } },
      { id: b.id, content: { ...b.content, title: "B" } },
    );

    await run("update", "--space", SPACE, "-");

    expect(api.writes).toHaveLength(2);
    expect(api.requests.filter((request) => request.endsWith("/components"))).toHaveLength(1);
  });

  it("should show every change in _diff on a dry run, writing nothing", async () => {
    const [story] = preconditions.hasStories({ slug: "home" });

    await run(
      "update",
      "home",
      "--space",
      SPACE,
      "--dry-run",
      "--set",
      "name=Home",
      "--set",
      "content.title=Welcome",
    );

    expect(api.writes).toEqual([]);
    expect(resultLines()).toEqual([
      expect.objectContaining({
        id: story.id,
        action: "update",
        _dry_run: true,
        _diff: {
          name: { from: story.name, to: "Home" },
          "content.title": { from: "Hello", to: "Welcome" },
        },
      }),
    ]);
  });

  it("should stop at a malformed line with exit 2, keeping earlier writes and leaving the rest unread", async () => {
    const [a, b, c] = preconditions.hasStories({}, {}, {});
    preconditions.stdinCarries(
      [
        JSON.stringify({ id: a.id, name: "A" }),
        '{"id": 2,}',
        JSON.stringify({ id: b.id, name: "B" }),
        JSON.stringify({ id: c.id, name: "C" }),
      ].join("\n"),
    );

    await run("update", "--space", SPACE, "-");

    expect(process.exitCode).toBe(2);
    expect(api.writes.map(({ id }) => id)).toEqual([a.id]);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({
        error: "Malformed input: record 2 (line 2) is not valid JSON.",
        line: 2,
      }),
    ]);
    expect(getReport("storyblok-stories-update-", SPACE)?.summary).toMatchObject({
      updateResults: { total: 2, succeeded: 1, failed: 1 },
    });
    expect(getReport("storyblok-stories-update-", SPACE)?.summary.updateResults).not.toHaveProperty(
      "unprocessed",
    );
    // So a command still writing to the pipe stops too.
    expect(process.stdin.destroyed).toBe(true);
  });

  it("should report the stories written before stdin fails", async () => {
    const [story] = preconditions.hasStories({});
    preconditions.stdinCarries("");
    Object.defineProperty(process, "stdin", {
      value: Readable.from(
        (async function* () {
          yield `${JSON.stringify({ id: story.id, name: "A" })}\n`;
          throw new Error("read EIO");
        })(),
      ),
      configurable: true,
    });
    preconditions.stdoutIsATerminal();

    await run("update", "--space", SPACE, "-");

    expect(process.exitCode).toBe(1);
    expect(stdoutText()).toMatch(new RegExp(`update +${story.id} +A`));
    expect(stderrErrors()).toHaveLength(1);
    expect(getReport("storyblok-stories-update-", SPACE)?.summary).toMatchObject({
      updateResults: { total: 1, succeeded: 1, failed: 0 },
    });
  });

  it("should check the space once, when a line first matches nothing", async () => {
    preconditions.spaceAnswers(200);
    preconditions.stdinCarriesStories({ id: 98, name: "A" }, { id: 99, name: "B" });

    await run("update", "--space", SPACE, "-");

    expect(stderrErrors().map(({ error }) => error)).toEqual([
      "No story matches the record's id.",
      "No story matches the record's id.",
    ]);
    expect(api.requests.filter((request) => request === `/v1/spaces/${SPACE}`)).toHaveLength(1);
  });

  it("should stop the run once when the space is missing", async () => {
    preconditions.stdinCarriesStories({ id: 98, name: "A" }, { id: 99, name: "B" });
    server.use(http.get(BASE, () => HttpResponse.json({ error: "Not found" }, { status: 404 })));

    await run("update", "--space", SPACE, "-");

    expect(stderrErrors()).toEqual([
      expect.objectContaining({
        error: "No space has this ID, or the access token cannot see it.",
      }),
    ]);
    expect(getReport("storyblok-stories-update-", SPACE)?.summary).toMatchObject({
      updateResults: { total: 1, failed: 1 },
    });
  });

  it("should publish, in the given languages, and read and write a release", async () => {
    const [story] = preconditions.hasStories({ slug: "home" });

    await run(
      "update",
      "home",
      "--space",
      SPACE,
      "--set",
      "content.title=Home",
      "--publish",
      "--language",
      "de",
      "--release",
      "7",
    );

    expect(api.requests).toContain(`${STORIES}/${story.id}?release_id=7`);
    expect(api.writes).toEqual([
      expect.objectContaining({ query: { publish: "true", lang: "de", release_id: "7" } }),
    ]);
  });

  it("should refuse a line for a story the release already holds, saying so, until --force", async () => {
    const [held, changed] = preconditions.hasStories({ release_ids: [7] }, { release_ids: [8] });
    const lines = [held, changed].map((story) => ({
      id: story.id,
      updated_at: "2026-11-01T10:00:00.000Z",
      content: { ...story.content, title: "New" },
    }));
    preconditions.stdinCarriesStories(...lines);

    await run("update", "--space", SPACE, "-", "--release", "7");

    expect(api.writes).toEqual([]);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({
        error: expect.stringContaining("The release already has content for this story"),
        line: 1,
      }),
      expect.objectContaining({
        error: expect.stringContaining("The story changed since this record was read"),
        line: 2,
      }),
    ]);

    process.exitCode = undefined;
    preconditions.stdinCarriesStories(lines[0]);
    await run("update", "--space", SPACE, "-", "--release", "7", "--force");

    expect(process.exitCode).toBeFalsy();
    expect(api.writes.map(({ id }) => id)).toEqual([held.id]);
  });

  it("should fail a story with --release when a field other than content would change", async () => {
    const [story] = preconditions.hasStories({});
    preconditions.stdinCarriesStories({ ...story, name: "Renamed" });

    await run("update", "--space", SPACE, "-", "--release", "7", "--dry-run");

    expect(process.exitCode).toBe(1);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({
        error: expect.stringContaining('--release writes only content, but "name" would change'),
      }),
    ]);
    expect(api.writes).toEqual([]);
  });

  it("should go on after a story that was saved but not published", async () => {
    const [a, b] = preconditions.hasStories({}, {});
    preconditions.stdinCarriesStories({ id: a.id, name: "A" }, { id: b.id, name: "B" });
    const saved: unknown[] = [];
    server.use(
      http.put(`${BASE}/stories/:id`, ({ params }) => {
        saved.push(Number(params.id));
        return HttpResponse.json(
          { error: "Publishing is not allowed", draft_saved: true, story: {} },
          { status: 403 },
        );
      }),
    );

    await run("update", "--space", SPACE, "-", "--publish");

    expect(process.exitCode).toBe(1);
    expect(saved).toEqual([a.id, b.id]);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({
        error: "The story was saved but not published: Publishing is not allowed",
        id: a.id,
      }),
      expect.objectContaining({ id: b.id }),
    ]);
  });

  it("should fail with exit 2 on --language without --publish", async () => {
    await run("update", "home", "--space", SPACE, "--set", "name=Home", "--language", "de");

    expect(process.exitCode).toBe(2);
    expect(api.requests).toEqual([]);
  });

  it("should not publish a folder, which would publish every story in it, but a story in the same run", async () => {
    const [folder, story] = preconditions.hasStories(
      { slug: "blog", is_folder: true },
      { slug: "a", full_slug: "blog/a" },
    );
    preconditions.stdinCarriesStories({ id: folder.id, name: "Blog" }, { id: story.id, name: "A" });

    await run("update", "--space", SPACE, "--publish", "--language", "de", "-");

    expect(process.exitCode).toBeFalsy();
    expect(api.writes.map(({ query }) => query)).toEqual([{}, { publish: "true", lang: "de" }]);
  });

  it.each([
    [
      "a line with only some content keys",
      [],
      (story: FakeStory) => ({ id: story.id, content: { title: "New" } }),
    ],
    ["--unset content.component", ["--unset", "content.component"], undefined],
    ["a block without component", ["--set", 'content.body=[{"headline":"x"}]'], undefined],
  ])(
    "should fail %s, which would leave a block the Visual Editor can't show",
    async (_name, flags, line) => {
      const [story] = preconditions.hasStories({});
      if (line) {
        preconditions.stdinCarriesStories(line(story));
      }

      await run("update", line ? "-" : String(story.id), "--space", SPACE, ...flags);

      expect(process.exitCode).toBe(1);
      expect(stderrErrors()).toEqual([
        expect.objectContaining({ error: expect.stringContaining('a block without "component"') }),
      ]);
      expect(api.writes).toEqual([]);
    },
  );

  it("should write a block given as JSON at a position in a list of blocks", async () => {
    const [story] = preconditions.hasStories({
      content: { _uid: "u", component: "page", body: [{ _uid: "b", component: "teaser" }] },
    });

    await run(
      "update",
      String(story.id),
      "--space",
      SPACE,
      "--set",
      'content.body.0={"_uid":"b","component":"teaser","headline":"Hi"}',
    );

    expect(writtenStory()[0].content).toEqual({
      _uid: "u",
      component: "page",
      body: [{ _uid: "b", component: "teaser", headline: "Hi" }],
    });
  });

  it("should type a value by the block that a later --set gives", async () => {
    const [story] = preconditions.hasStories({ content: { _uid: "u", component: "teaser" } });

    await run(
      "update",
      String(story.id),
      "--space",
      SPACE,
      "--set",
      "content.featured=false",
      "--set",
      "content.component=page",
    );

    expect(writtenStory()[0].content).toEqual({ _uid: "u", component: "page", featured: false });
  });

  it("should fail with exit 1 only the piped story whose block types a value differently", async () => {
    const [page, teaser] = preconditions.hasStories(
      {},
      { content: { _uid: "t", component: "teaser" } },
    );
    preconditions.stdinCarriesStories({ id: page.id }, { id: teaser.id });

    await run("update", "--space", SPACE, "--set", "content.featured=yes", "-");

    expect(process.exitCode).toBe(1);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({ error: '--set: "content.featured" takes true or false.', line: 1 }),
    ]);
    expect(api.writes.map(({ id }) => id)).toEqual([teaser.id]);
  });

  it("should stop at a release the space doesn't have, with the API's message", async () => {
    const message = "The selected release could not be found or has already been deployed.";
    server.use(
      http.get(`${BASE}/stories/:id`, ({ request }) =>
        new URL(request.url).searchParams.has("release_id")
          ? HttpResponse.json({ error: message }, { status: 404 })
          : undefined,
      ),
    );
    const [a, b] = preconditions.hasStories({}, {});
    preconditions.stdinCarriesStories({ id: a.id }, { id: b.id });

    await run("update", "--space", SPACE, "--release", "9", "--set", "content.title=X", "-");

    expect(process.exitCode).toBe(1);
    expect(stderrErrors()).toEqual([expect.objectContaining({ error: message })]);
    expect(api.writes).toEqual([]);
  });

  it("should list the blocks again after a failed listing, so one failure fails one story", async () => {
    let listings = 0;
    server.use(
      http.get(`${BASE}/components`, () => {
        listings += 1;
        return listings === 1
          ? HttpResponse.json({ error: "Oops" }, { status: 500 })
          : HttpResponse.json({ components: COMPONENTS });
      }),
    );
    const [a, b] = preconditions.hasStories({}, {});
    preconditions.stdinCarriesStories({ id: a.id }, { id: b.id });

    await run("update", "--space", SPACE, "--set", "content.title=X", "-");

    expect(stderrErrors()).toEqual([expect.objectContaining({ line: 1 })]);
    expect(api.writes.map(({ id }) => id)).toEqual([b.id]);
  });

  it("should fail --language with a code the space doesn't have, before any write", async () => {
    const [a, b] = preconditions.hasStories({}, {});
    preconditions.stdinCarriesStories({ id: a.id, name: "A" }, { id: b.id, name: "B" });

    await run("update", "--space", SPACE, "--publish", "--language", "xx", "-");

    expect(process.exitCode).toBe(2);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({ error: expect.stringContaining('the space has no language "xx"') }),
    ]);
    expect(api.writes).toEqual([]);
  });

  it("should fail with exit 2 on more than one --language code, which the API doesn't document", async () => {
    await run(
      "update",
      "home",
      "--space",
      SPACE,
      "--set",
      "name=X",
      "--publish",
      "--language",
      "de,fr",
    ).catch(() => {});

    expect(process.exitCode).toBe(2);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({ error: expect.stringContaining("Pass one language code.") }),
    ]);
    expect(api.requests).toEqual([]);
  });

  it("should skip a line whose tags are in another order and whose times lack milliseconds", async () => {
    const [story] = preconditions.hasStories({
      tag_list: ["a", "b"],
      publish_at: "2027-01-15T10:00:00.000Z",
    });
    preconditions.stdinCarriesStories({
      id: story.id,
      tag_list: ["b", "a"],
      publish_at: "2027-01-15T10:00:00Z",
    });

    await run("update", "--space", SPACE, "-");

    expect(api.writes).toEqual([]);
    expect(resultLines()).toEqual([expect.objectContaining({ _reason: "unchanged" })]);
  });

  it("should say that --publish publishes only a changed story, when nothing is to change", async () => {
    await run("update", "home", "--space", SPACE, "--publish");

    expect(process.exitCode).toBe(2);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({
        error:
          "Nothing to update: pass --set, --unset, or --data. --publish publishes only a story that this command changes.",
      }),
    ]);
  });

  it("should show examples and the docs page in the help of update", async () => {
    await run("update", "--help").catch(() => {});

    expect(stdoutText()).toMatchSnapshot();
    expect(
      stdoutText()
        .split("\n")
        .filter((line) => line.length > 80),
    ).toEqual([]);
  });
});

describe("stories delete", () => {
  const STORIES = `/v1/spaces/${SPACE}/stories`;
  const resultLines = () =>
    stdoutText()
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  const deleted = (...stories: FakeStory[]) =>
    stories.map(({ id, uuid, full_slug, name, is_folder, updated_at }) => ({
      id,
      uuid,
      full_slug,
      name,
      is_folder,
      updated_at,
      action: "delete",
    }));
  /** `content` that references `story`, as a link field in a nested block does. */
  const referencing = (story: FakeStory) => ({
    component: "page",
    body: [{ component: "teaser", link: { id: story.uuid, linktype: "story" } }],
  });

  it("should delete the same stories from several targets as from the same set piped in", async () => {
    const [byId, bySlug, byUuid] = preconditions.hasStories({}, {}, {});

    await run("delete", String(byId.id), bySlug.full_slug, byUuid.uuid, "--yes", "--space", SPACE);
    const fromTargets = resultLines();
    stdoutWrites.length = 0;
    api.stories.push(...[byId, bySlug, byUuid].map((story) => ({ ...story })));
    api.trash = [];
    preconditions.stdinCarriesStories(byId, bySlug, byUuid);
    await run("delete", "-", "--yes", "--space", SPACE);

    expect(fromTargets).toEqual(deleted(byId, bySlug, byUuid));
    expect(resultLines()).toEqual(fromTargets);
    expect(api.deletes).toEqual([byId.id, bySlug.id, byUuid.id, byId.id, bySlug.id, byUuid.id]);
    expect(api.stories).toEqual([]);
  });

  it("should fail only the target that matches nothing, and delete the others", async () => {
    const [first, second] = preconditions.hasStories({}, {});

    await run(
      "delete",
      first.full_slug,
      "no-such-story",
      second.full_slug,
      "--yes",
      "--space",
      SPACE,
    );

    expect(resultLines()).toEqual(deleted(first, second));
    expect(stderrErrors()).toEqual([
      expect.objectContaining({
        error: 'No story matches the given ID, uuid, or full slug: "no-such-story".',
      }),
    ]);
    expect(process.exitCode).toBe(1);
  });

  it("should ask once, naming each story and folder, and delete nothing when the answer is no", async () => {
    const [story] = preconditions.hasStories({ full_slug: "en/old" });
    const [folder, drafts] = preconditions.hasFolder(
      "en/archive",
      { slug: "drafts", is_folder: true },
      { slug: "a" },
    );
    preconditions.hasStories({ full_slug: "en/archive/drafts/b", parent_id: drafts.id });
    preconditions.personAtTheTerminalAnswers(false);

    await run("delete", "en/old", "en/archive", "--recursive", "--space", SPACE);

    expect(vi.mocked(confirm).mock.calls[0][0].message).toBe(
      `Delete 2 stories: story "en/old" (ID ${story.id}), folder "en/archive" (ID ${folder.id}) with 2 stories and 1 folder in it?`,
    );
    expect(api.deletes).toEqual([]);
    expect(process.exitCode).toBeFalsy();
  });

  it("should exit 2 before any request without --yes when reading stdin or without a terminal", async () => {
    const [story] = preconditions.hasStories({});

    await run("delete", story.full_slug, "--space", SPACE);
    preconditions.stdinCarriesStories(story);
    await run("delete", "-", "--space", SPACE);

    expect(stderrErrors()).toEqual([
      expect.objectContaining({ error: expect.stringContaining("Pass --yes") }),
      expect.objectContaining({ error: expect.stringContaining("Pass --yes") }),
    ]);
    expect(api.requests).toEqual([]);
    expect(process.exitCode).toBe(2);
  });

  it("should fail a folder without --recursive, with a hint", async () => {
    const [folder] = preconditions.hasFolder("en/archive", { slug: "old" });

    await run("delete", "en/archive", "--yes", "--space", SPACE);

    expect(stderrErrors()).toEqual([
      expect.objectContaining({
        id: folder.id,
        error: "The story is a folder. Pass --recursive to delete it and everything in it.",
      }),
    ]);
    expect(api.deletes).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it("should delete a folder with --recursive in one request, with a result line for each story in it", async () => {
    const [folder, old, nested] = preconditions.hasFolder(
      "en/archive",
      { slug: "old" },
      { slug: "2023", is_folder: true },
    );
    const [deep] = preconditions.hasStories({
      parent_id: nested.id,
      slug: "deep",
      full_slug: "en/archive/2023/deep",
    });
    const [sibling] = preconditions.hasStories({ full_slug: "en/archive-2" });

    await run("delete", "en/archive", "--recursive", "--yes", "--space", SPACE);

    expect(resultLines()).toEqual(deleted(folder, old, nested, deep));
    expect(api.deletes).toEqual([folder.id]);
    expect(api.stories).toEqual([sibling]);
  });

  it("should list a folder's stories on a dry run, deleting nothing", async () => {
    const [folder, old] = preconditions.hasFolder("en/archive", { slug: "old" });
    const [story] = preconditions.hasStories({});

    await run(
      "delete",
      "en/archive",
      story.full_slug,
      "--recursive",
      "--dry-run",
      "--space",
      SPACE,
    );

    expect(resultLines()).toEqual(
      deleted(folder, old, story).map((line) => ({ ...line, _dry_run: true })),
    );
    expect(api.deletes).toEqual([]);
  });

  it("should skip a later line for a story its folder took with it, in a dry run too", async () => {
    const [folder, old] = preconditions.hasFolder("en/archive", { slug: "old" });
    const skipped = {
      ...deleted(old)[0],
      action: "skip",
      _skipped: true,
      _reason: "deleted_with_folder",
    };

    for (const dryRun of [["--dry-run"], []]) {
      stdoutWrites.length = 0;
      preconditions.stdinCarriesStories(folder, old, { full_slug: old.full_slug });
      await run("delete", "-", "--recursive", "--yes", "--space", SPACE, ...dryRun);
      const extra = dryRun.length ? { _dry_run: true } : {};
      expect(resultLines()).toEqual(
        [...deleted(folder, old), skipped, skipped].map((line) => ({ ...line, ...extra })),
      );
    }
    expect(api.deletes).toEqual([folder.id]);
    expect(process.exitCode).toBeFalsy();
  });

  it("should leave out of a folder's lines a story an earlier line deleted, in a dry run too", async () => {
    const [folder, old] = preconditions.hasFolder("en/archive", { slug: "old" });

    preconditions.stdinCarriesStories(old, folder);
    await run("delete", "-", "--recursive", "--dry-run", "--space", SPACE);

    expect(resultLines()).toEqual(
      deleted(old, folder).map((line) => ({ ...line, _dry_run: true })),
    );
  });

  it("should treat a story in the trash as one the space doesn't have", async () => {
    const [story] = preconditions.hasStories({});
    api.trash.push({ ...api.stories.pop()!, deleted_at: "2026-12-04T10:00:00.000Z" });

    await run("delete", String(story.id), "--yes", "--space", SPACE);

    expect(stderrErrors()).toEqual([
      {
        id: story.id,
        error: `No story matches the given ID, uuid, or full slug: "${story.id}".`,
      },
    ]);
    expect(api.deletes).toEqual([]);
  });

  it("should skip a referenced story with --if-unreferenced, and delete the rest", async () => {
    const [linked, unlinked] = preconditions.hasStories({}, {});
    preconditions.hasStories({ content: referencing(linked) });

    await run(
      "delete",
      linked.full_slug,
      unlinked.full_slug,
      "--if-unreferenced",
      "--yes",
      "--space",
      SPACE,
    );

    expect(resultLines()).toEqual([
      { ...deleted(linked)[0], action: "skip", _skipped: true, _reason: "referenced" },
      ...deleted(unlinked),
    ]);
    expect(api.deletes).toEqual([unlinked.id]);
  });

  it("should skip a folder with --if-unreferenced when a story outside it references one inside", async () => {
    const [kept, inside] = preconditions.hasFolder("kept", { slug: "a" });
    preconditions.hasStories({ content: referencing(inside) });
    // References inside a folder go with it.
    const [gone, , self] = preconditions.hasFolder("gone", { slug: "a" }, { slug: "b" });
    api.stories.find((story) => story.id === self.id)!.content = referencing(gone);

    await run(
      "delete",
      "kept",
      "gone",
      "--recursive",
      "--if-unreferenced",
      "--yes",
      "--space",
      SPACE,
    );

    expect(resultLines()[0]).toEqual(
      expect.objectContaining({ id: kept.id, action: "skip", _reason: "referenced" }),
    );
    expect(api.deletes).toEqual([gone.id]);
  });

  it("should refuse a stale line, and delete it under --force", async () => {
    const [story] = preconditions.hasStories({});
    const stale = { ...story, updated_at: "2026-11-01T10:00:00.000Z" };

    preconditions.stdinCarriesStories(stale);
    await run("delete", "-", "--yes", "--space", SPACE);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({ line: 1, error: expect.stringContaining("Pass --force") }),
    ]);
    expect(api.deletes).toEqual([]);

    preconditions.stdinCarriesStories(stale);
    await run("delete", "-", "--yes", "--force", "--space", SPACE);
    expect(api.deletes).toEqual([story.id]);
  });

  it("should pass a rerun with --if-exists, skipping what the first run deleted", async () => {
    const [story] = preconditions.hasStories({});

    for (let attempt = 0; attempt < 2; attempt += 1) {
      preconditions.stdinCarriesStories(story);
      await run("delete", "-", "--yes", "--if-exists", "--space", SPACE);
    }
    await run("delete", story.full_slug, "--yes", "--if-exists", "--space", SPACE);

    expect(resultLines()).toEqual([
      ...deleted(story),
      { ...deleted(story)[0], action: "skip", _skipped: true, _reason: "not_found" },
      {
        id: null,
        uuid: null,
        full_slug: story.full_slug,
        name: null,
        is_folder: null,
        updated_at: null,
        action: "skip",
        _skipped: true,
        _reason: "not_found",
      },
    ]);
    expect(process.exitCode).toBeFalsy();
  });

  it("should fetch, then delete: two requests per story", async () => {
    const [story] = preconditions.hasStories({});
    preconditions.stdinCarriesStories(story);

    await run("delete", "-", "--yes", "--space", SPACE);

    expect(api.requests).toEqual([`${STORIES}/${story.id}`, `${STORIES}/${story.id}`]);
  });

  it("should fail a story named twice on its second target or line, in a dry run too", async () => {
    const [story] = preconditions.hasStories({});

    for (const dryRun of [["--dry-run"], []]) {
      await run("delete", String(story.id), story.full_slug, "--yes", "--space", SPACE, ...dryRun);
    }
    api.stories.push({ ...story });
    api.trash = [];
    preconditions.stdinCarriesStories(story, story);
    await run("delete", "-", "--yes", "--space", SPACE);

    expect(stderrErrors().map(({ error }) => error)).toEqual([
      `No story matches the given ID, uuid, or full slug: "${story.full_slug}".`,
      `No story matches the given ID, uuid, or full slug: "${story.full_slug}".`,
      "No story matches the record's id.",
    ]);
    expect(api.deletes).toEqual([story.id, story.id]);
  });

  it("should skip a target its folder took with it", async () => {
    const [folder, old] = preconditions.hasFolder("en/archive", { slug: "old" });

    await run("delete", "en/archive", "en/archive/old", "--recursive", "--yes", "--space", SPACE);

    expect(resultLines()).toEqual([
      ...deleted(folder, old),
      { ...deleted(old)[0], action: "skip", _skipped: true, _reason: "deleted_with_folder" },
    ]);
  });

  it("should list and search a folder of more than 100 stories page by page", async () => {
    const children = Array.from({ length: 101 }, (_, index) => ({ slug: `s${index}` }));
    const [, ...stories] = preconditions.hasFolder("big", ...children);
    // Only the last story, past the first page and the first search chunk, is referenced.
    preconditions.hasStories({ content: referencing(stories.at(-1)!) });

    await run("delete", "big", "--recursive", "--dry-run", "--space", SPACE);
    const listed = resultLines().length;
    stdoutWrites.length = 0;
    await run("delete", "big", "--recursive", "--if-unreferenced", "--dry-run", "--space", SPACE);

    expect(listed).toBe(102);
    expect(resultLines()).toEqual([expect.objectContaining({ _reason: "referenced" })]);
  });

  it("should delete in a dry run what the real run deletes, when only an earlier line references it", async () => {
    const [b] = preconditions.hasStories({});
    const [a] = preconditions.hasStories({ content: referencing(b) });
    const args = [
      "delete",
      a.full_slug,
      b.full_slug,
      "--if-unreferenced",
      "--yes",
      "--space",
      SPACE,
    ];

    await run(...args, "--dry-run");
    const dryRun = resultLines().map(({ id, action }) => ({ id, action }));
    stdoutWrites.length = 0;
    await run(...args);

    expect(dryRun).toEqual([
      { id: a.id, action: "delete" },
      { id: b.id, action: "delete" },
    ]);
    expect(resultLines().map(({ id, action }) => ({ id, action }))).toEqual(dryRun);
  });

  it("should look up a repeated target once, failing it on each of its lines", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    // `777` is one story's ID and another's full slug: the lookup fails as ambiguous.
    preconditions.hasStories({ id: 777 }, { id: 778, slug: "777" });

    await run("delete", "777", "777", "--yes", "--space", SPACE);
    await new Promise((resolve) => setTimeout(resolve, 10));
    process.off("unhandledRejection", onUnhandled);

    expect(unhandled).toEqual([]);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({ error: expect.stringContaining("2 stories match") }),
      expect.objectContaining({ error: expect.stringContaining("2 stories match") }),
    ]);
    expect(api.deletes).toEqual([]);
  });

  it("should skip a line whose uppercase uuid names a story its folder took with it", async () => {
    const [folder, old] = preconditions.hasFolder("en/archive", {
      slug: "old",
      uuid: "abcdef00-0000-4000-8000-000000000001",
    });
    preconditions.stdinCarriesStories({ id: folder.id }, { uuid: old.uuid.toUpperCase() });

    await run("delete", "-", "--recursive", "--yes", "--space", SPACE);

    expect(process.exitCode).toBeFalsy();
    expect(resultLines().at(-1)).toMatchObject({ id: old.id, _reason: "deleted_with_folder" });
  });

  it("should plan a confirmed delete once, listing and searching a folder one time", async () => {
    preconditions.hasFolder("en/archive", { slug: "old" });
    preconditions.personAtTheTerminalAnswers(true);

    await run("delete", "en/archive", "--recursive", "--if-unreferenced", "--space", SPACE);

    expect(api.deletes).toHaveLength(1);
    expect(api.requests.filter((request) => request.includes("starts_with"))).toHaveLength(1);
    expect(api.requests.filter((request) => request.includes("reference_search"))).toHaveLength(1);
  });

  it("should leave out of the prompt a folder that fails without --recursive", async () => {
    const [story] = preconditions.hasStories({ full_slug: "en/old" });
    preconditions.hasFolder("en/archive", { slug: "a" });
    preconditions.personAtTheTerminalAnswers(true);

    await run("delete", "en/old", "en/archive", "--space", SPACE);

    expect(vi.mocked(confirm).mock.calls[0][0].message).toBe(
      `Delete story "en/old" (ID ${story.id})?`,
    );
    expect(api.deletes).toEqual([story.id]);
    // The folder fails on its own line.
    expect(process.exitCode).toBe(1);
  });

  it("should count each story of a folder in the report's total, as in succeeded", async () => {
    preconditions.hasFolder("en/archive", { slug: "a" }, { slug: "b" });

    await run("delete", "en/archive", "--recursive", "--yes", "--space", SPACE);

    expect(getReport("storyblok-stories-delete-", SPACE)?.summary.deleteResults).toMatchObject({
      total: 3,
      succeeded: 3,
    });
  });

  it("should show examples and the docs page in the help of delete", async () => {
    const help = storiesCommand.commands.find((command) => command.name() === "delete")!;
    const text = stripVTControlCharacters(help.helpInformation());

    expect(text).toContain("--recursive");
    expect(text).toContain("--if-unreferenced");
    expect(text).toContain("stories/delete");
  });
});

describe("stories create", () => {
  const STORIES = `/v1/spaces/${SPACE}/stories`;
  const createdStory = () => api.creates.map(({ story }) => story);
  const resultLines = () =>
    stdoutText()
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));

  it("should create a story in the folder its full slug names, printing a line the next command reads", async () => {
    const [blog] = preconditions.hasStories({ slug: "blog", is_folder: true });

    await run(
      "create",
      "blog/hello",
      "--space",
      SPACE,
      "--set",
      "content.component=page",
      "--set",
      "content.title=Hi",
    );

    expect(process.exitCode).toBeFalsy();
    expect(createdStory()).toEqual([
      {
        name: "hello",
        slug: "hello",
        parent_id: blog.id,
        content: { component: "page", title: "Hi" },
      },
    ]);
    const created = api.stories.at(-1);
    expect(resultLines()).toEqual([
      {
        id: created?.id,
        uuid: created?.uuid,
        full_slug: "blog/hello",
        name: "hello",
        is_folder: false,
        updated_at: created?.updated_at,
        action: "create",
      },
    ]);
    expect(api.requests).toEqual([
      `/v1/spaces/${SPACE}/components`,
      `${STORIES}?with_slug=blog`,
      STORIES,
    ]);
  });

  it("should create a folder at the root, with the name given", async () => {
    await run("create", "blog", "--space", SPACE, "--set", "is_folder=true", "--set", "name=Blog");

    expect(createdStory()).toEqual([{ name: "Blog", slug: "blog", is_folder: true }]);
    expect(resultLines()).toEqual([
      expect.objectContaining({ full_slug: "blog", action: "create" }),
    ]);
  });

  it("should fail with exit 1 and name a missing parent folder, creating nothing", async () => {
    await run("create", "blog/hello", "--space", SPACE, "--set", "content.component=page");

    expect(process.exitCode).toBe(1);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({
        error: 'The parent folder "blog" doesn\'t exist. Pass --parents to create it.',
      }),
    ]);
    expect(api.creates).toEqual([]);
  });

  it("should fail when the parent is a story, not a folder", async () => {
    preconditions.hasStories({ slug: "blog" });

    await run("create", "blog/hello", "--space", SPACE, "--set", "content.component=page");

    expect(stderrErrors()).toEqual([
      expect.objectContaining({ error: 'The parent "blog" is a story, not a folder.' }),
    ]);
    expect(api.creates).toEqual([]);
  });

  it("should create two missing levels of folders with --parents, each with its own result line", async () => {
    await run(
      "create",
      "news/2026/launch",
      "--space",
      SPACE,
      "--parents",
      "--set",
      "content.component=page",
    );

    expect(process.exitCode).toBeFalsy();
    const [news, year] = api.stories;
    expect(createdStory()).toEqual([
      { name: "news", slug: "news", is_folder: true },
      { name: "2026", slug: "2026", is_folder: true, parent_id: news.id },
      { name: "launch", slug: "launch", parent_id: year.id, content: { component: "page" } },
    ]);
    expect(resultLines().map(({ full_slug, action }) => ({ full_slug, action }))).toEqual([
      { full_slug: "news", action: "create" },
      { full_slug: "news/2026", action: "create" },
      { full_slug: "news/2026/launch", action: "create" },
    ]);
    expect(getReport("storyblok-stories-create-", SPACE)?.summary).toMatchObject({
      // One record in, three created: the total counts result lines, as for a folder's delete.
      createResults: { total: 3, succeeded: 3 },
    });
  });

  it("should look up and create a parent folder once per run, reusing it for later lines", async () => {
    preconditions.stdinCarriesStories(
      { full_slug: "blog/a", content: { component: "page" } },
      { full_slug: "blog/b", content: { component: "page" } },
    );

    await run("create", "--space", SPACE, "--parents", "-");

    expect(api.requests.filter((request) => request === `${STORIES}?with_slug=blog`)).toHaveLength(
      1,
    );
    expect(createdStory().filter((story) => story.is_folder)).toHaveLength(1);
    expect(resultLines().map(({ full_slug }) => full_slug)).toEqual(["blog", "blog/a", "blog/b"]);
  });

  it("should reuse a folder an earlier line of the run created", async () => {
    preconditions.stdinCarriesStories(
      { full_slug: "blog", is_folder: true },
      { full_slug: "blog/a", content: { component: "page" } },
    );

    await run("create", "--space", SPACE, "-");

    expect(process.exitCode).toBeFalsy();
    expect(api.requests.filter((request) => request.includes("with_slug"))).toEqual([]);
    expect(createdStory()[1]).toMatchObject({ parent_id: api.stories[0].id });
  });

  it("should create nothing when the content doesn't fit the space's blocks, naming the field", async () => {
    preconditions.hasStories({ slug: "blog", is_folder: true });

    await run(
      "create",
      "blog/new/hello",
      "--space",
      SPACE,
      "--parents",
      "--set",
      "content.component=page",
      "--set",
      "content.subtitle=Hi",
    );

    expect(process.exitCode).toBe(1);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({
        error: `The content doesn't fit the space's blocks: "page" has no field "subtitle".`,
      }),
    ]);
    expect(api.creates).toEqual([]);
  });

  it("should create lines from another space where their full slugs say, without their IDs or parent", async () => {
    const [docs] = preconditions.hasStories({ id: 50, slug: "docs", is_folder: true });
    preconditions.stdinCarriesStories({
      ...makeStory({ id: 900, slug: "intro", full_slug: "docs/intro", parent_id: 899 }),
      name: "Intro",
      _source: "other space",
      created_at: "2026-11-01T10:00:00.000Z",
    });

    await run("create", "--space", SPACE, "-");

    expect(process.exitCode).toBeFalsy();
    expect(createdStory()).toEqual([
      {
        name: "Intro",
        slug: "intro",
        is_folder: false,
        parent_id: docs.id,
        content: { _uid: "uid-900", component: "page", title: "Hello" },
      },
    ]);
    expect(resultLines()[0]).toMatchObject({ full_slug: "docs/intro", action: "create" });
    expect(resultLines()[0].id).not.toBe(900);
  });

  it("should fail an existing full slug with the API's error, and skip it as exists with --if-not-exists", async () => {
    const [existing] = preconditions.hasStories({ slug: "home", name: "Home" });
    const args = ["create", "home", "--space", SPACE, "--set", "content.component=page"];

    await run(...args);

    expect(process.exitCode).toBe(1);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({ status: 422, details: { slug: ["Slug `home` already taken"] } }),
    ]);
    expect(api.stories).toEqual([existing]);

    process.exitCode = undefined;
    stdoutWrites.length = 0;
    await run(...args, "--if-not-exists");

    expect(process.exitCode).toBeFalsy();
    expect(resultLines()).toEqual([
      {
        id: existing.id,
        uuid: existing.uuid,
        full_slug: "home",
        name: "Home",
        is_folder: false,
        updated_at: existing.updated_at,
        action: "skip",
        _skipped: true,
        _reason: "exists",
      },
    ]);
    expect(api.creates).toHaveLength(1);
  });

  it("should show each story's fields in _diff on a dry run, creating nothing", async () => {
    preconditions.hasStories({ slug: "home" });
    preconditions.stdinCarriesStories(
      { full_slug: "news/launch", content: { component: "page", title: "Launch" } },
      { full_slug: "home", content: { component: "page" } },
    );

    await run("create", "--space", SPACE, "--parents", "--dry-run", "-");

    expect(api.creates).toEqual([]);
    expect(resultLines()).toEqual([
      {
        id: null,
        uuid: null,
        full_slug: "news",
        name: "news",
        is_folder: true,
        updated_at: null,
        action: "create",
        _diff: {
          name: { from: null, to: "news" },
          slug: { from: null, to: "news" },
          is_folder: { from: null, to: true },
        },
        _dry_run: true,
      },
      expect.objectContaining({
        id: null,
        full_slug: "news/launch",
        _diff: {
          name: { from: null, to: "launch" },
          slug: { from: null, to: "launch" },
          content: { from: null, to: { component: "page", title: "Launch" } },
        },
      }),
    ]);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({ error: "A story with this full slug exists." }),
    ]);
  });

  it("should publish a story it creates, but not a folder", async () => {
    await run("create", "blog", "--space", SPACE, "--set", "is_folder=true", "--publish");
    await run("create", "home", "--space", SPACE, "--set", "content.component=page", "--publish");

    expect(api.creates.map(({ query }) => query)).toEqual([{}, { publish: "true" }]);
  });

  it("should go on after a story that was created but not published", async () => {
    api.publishRefused = true;
    preconditions.stdinCarriesStories(
      { full_slug: "a", content: { component: "page" } },
      { full_slug: "b", content: { component: "page" } },
    );

    await run("create", "--space", SPACE, "--publish", "-");

    expect(process.exitCode).toBe(1);
    expect(api.creates).toHaveLength(2);
    const [a] = api.stories;
    expect(stderrErrors()).toEqual([
      expect.objectContaining({
        error: `The story was created (ID ${a.id}) but not published: Publishing is not allowed`,
        details: { error: "Publishing is not allowed", draft_saved: true },
      }),
      expect.objectContaining({ line: 2 }),
    ]);
  });

  it.each([
    [["--set", "slug=other"], '"slug" comes from the full slug. Leave it out.'],
    [["--data", '{"parent_id":1}'], '"parent_id" comes from the full slug. Leave it out.'],
    [[], "A story that isn't a folder needs content.component."],
  ])("should fail with exit 2 on %j, creating nothing", async (flags, error) => {
    await run("create", "home", "--space", SPACE, ...flags);

    expect(process.exitCode).toBe(2);
    expect(stderrErrors()).toEqual([expect.objectContaining({ error })]);
    expect(api.creates).toEqual([]);
  });

  it("should exit 2 without a target", async () => {
    await run("create", "--space", SPACE, "--set", "is_folder=true");

    expect(process.exitCode).toBe(2);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({
        error: "Pass the full slug of the story to create, or `-` to read stories from stdin.",
      }),
    ]);
  });

  it("should fail a piped line without a full slug", async () => {
    preconditions.stdinCarriesStories({ slug: "hello", content: { component: "page" } });

    await run("create", "--space", SPACE, "-");

    expect(process.exitCode).toBe(1);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({ error: "The record has no full_slug.", line: 1 }),
    ]);
  });

  it("should report the API's error for a taken full slug under --publish, not a created story", async () => {
    preconditions.hasStories({ slug: "home" });

    await run("create", "home", "--space", SPACE, "--set", "content.component=page", "--publish");

    expect(process.exitCode).toBe(1);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({ status: 422, details: { slug: ["Slug `home` already taken"] } }),
    ]);
  });

  it("should create a folder's start page from a full slug ending in a slash, with the folder's slug", async () => {
    const [blog] = preconditions.hasStories({ slug: "blog", is_folder: true });
    preconditions.stdinCarriesStories({
      ...makeStory({ slug: "home", full_slug: "blog/", parent_id: 899 }),
      is_startpage: true,
    });
    await run("create", "--space", SPACE, "-");
    await run("create", "blog/", "--space", SPACE, "--set", "content.component=page");

    expect(createdStory()).toEqual([
      expect.objectContaining({ slug: "blog", is_startpage: true, parent_id: blog.id }),
      {
        name: "blog",
        slug: "blog",
        is_startpage: true,
        parent_id: blog.id,
        content: { component: "page" },
      },
    ]);
    expect(resultLines()[0]).toMatchObject({ full_slug: "blog/", action: "create" });
  });

  it("should fail with exit 2 on is_startpage in the flags, and leave it out of a line", async () => {
    preconditions.hasStories({ slug: "blog", is_folder: true });
    const flags = ["--set", "content.component=page"];

    await run("create", "blog/hello", "--space", SPACE, ...flags, "--set", "is_startpage=true");
    expect(process.exitCode).toBe(2);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({ error: '"is_startpage" comes from the full slug. Leave it out.' }),
    ]);

    process.exitCode = undefined;
    preconditions.stdinCarriesStories({
      full_slug: "blog/hello",
      is_startpage: true,
      content: { component: "page" },
    });
    await run("create", "--space", SPACE, "-");
    expect(process.exitCode).toBeFalsy();
    expect(createdStory()).toEqual([expect.not.objectContaining({ is_startpage: true })]);
    expect(api.stories.at(-1)?.full_slug).toBe("blog/hello");
  });

  it("should drop group_id from a piped line, which links alternates in its own space", async () => {
    preconditions.stdinCarriesStories({
      full_slug: "home",
      group_id: "11111111-2222-4333-8444-555555555555",
      content: { component: "page" },
    });

    await run("create", "--space", SPACE, "-");

    expect(createdStory()).toEqual([
      { name: "home", slug: "home", content: { component: "page" } },
    ]);
  });

  it("should see on a dry run what earlier lines would create, failing where the real run would", async () => {
    preconditions.stdinCarriesStories(
      { full_slug: "a", content: { component: "page" } },
      { full_slug: "a", content: { component: "page" } },
      { full_slug: "a/b", content: { component: "page" } },
    );

    await run("create", "--space", SPACE, "--parents", "--dry-run", "-");

    expect(resultLines().map(({ full_slug }) => full_slug)).toEqual(["a"]);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({
        error: "An earlier line of this dry run creates a story with this full slug.",
        line: 2,
      }),
      expect.objectContaining({ error: 'The parent "a" is a story, not a folder.', line: 3 }),
    ]);
  });

  it("should stop the run once when the space is missing, also without a lookup", async () => {
    preconditions.spaceAnswers(404);
    preconditions.stdinCarriesStories(
      { full_slug: "a", content: { component: "page" } },
      { full_slug: "b", content: { component: "page" } },
    );

    await run("create", "--space", SPACE, "-");

    expect(process.exitCode).toBe(1);
    expect(stderrErrors()).toEqual([
      expect.objectContaining({
        error: "No space has this ID, or the access token cannot see it.",
        status: 404,
      }),
    ]);
    expect(getReport("storyblok-stories-create-", SPACE)?.summary).toMatchObject({
      createResults: { total: 1, failed: 1 },
    });
  });

  it("should name the parent folder whose creation failed", async () => {
    server.use(
      http.post(`${BASE}/stories`, () =>
        HttpResponse.json({ error: "Stories limit reached" }, { status: 422 }),
      ),
    );

    await run(
      "create",
      "news/launch",
      "--space",
      SPACE,
      "--parents",
      "--set",
      "content.component=page",
    );

    expect(stderrErrors()).toEqual([
      expect.objectContaining({
        error: expect.stringMatching(/^Creating the parent folder "news" failed: /),
        status: 422,
      }),
    ]);
  });

  it("should report another writer's story at the full slug as the API's error under --publish", async () => {
    server.use(
      http.post(`${BASE}/stories`, () => {
        // Someone else creates the story between the lookup and this create.
        api.stories.push(makeStory({ slug: "home" }));
        return HttpResponse.json({ slug: ["Slug `home` already taken"] }, { status: 422 });
      }),
    );

    await run("create", "home", "--space", SPACE, "--set", "content.component=page", "--publish");

    expect(stderrErrors()).toEqual([
      expect.objectContaining({ status: 422, details: { slug: ["Slug `home` already taken"] } }),
    ]);
  });

  it("should copy a folder whose content the API filled in, without a block check", async () => {
    preconditions.stdinCarriesStories({
      full_slug: "docs",
      is_folder: true,
      content: { component: "root", body: [] },
    });

    await run("create", "--space", SPACE, "-");

    expect(process.exitCode).toBeFalsy();
    expect(createdStory()).toEqual([expect.objectContaining({ slug: "docs", is_folder: true })]);
  });

  it("should look up an existing full slug with one request under --if-not-exists", async () => {
    preconditions.hasStories({ slug: "home" });

    await run(
      "create",
      "home",
      "--space",
      SPACE,
      "--set",
      "content.component=page",
      "--if-not-exists",
    );
    await run(
      "create",
      "about",
      "--space",
      SPACE,
      "--set",
      "content.component=page",
      "--if-not-exists",
      "--publish",
    );

    expect(api.requests.filter((request) => request.startsWith(STORIES))).toEqual([
      `${STORIES}?with_slug=home`,
      `${STORIES}?with_slug=about`,
      `${STORIES}?publish=true`,
    ]);
  });

  it("should leave out a line's publishing times, and send its translated slugs without IDs", async () => {
    preconditions.stdinCarriesStories({
      full_slug: "home",
      content: { component: "page" },
      first_published_at: "2026-01-01T10:00:00.000Z",
      publish_at: "2027-01-15T10:00:00.000Z",
      expire_at: null,
      translated_slugs: [{ id: 5, lang: "de", slug: "start", name: "Start", published: true }],
    });

    await run("create", "--space", SPACE, "-");

    expect(createdStory()).toEqual([
      {
        name: "home",
        slug: "home",
        content: { component: "page" },
        translated_slugs_attributes: [{ lang: "de", slug: "start", name: "Start" }],
      },
    ]);
  });

  it("should type a value by the block that a later --set gives", async () => {
    await run(
      "create",
      "home",
      "--space",
      SPACE,
      "--set",
      "content.featured=false",
      "--set",
      "content.component=page",
    );

    expect(createdStory()[0].content).toEqual({ featured: false, component: "page" });
  });

  it("should show examples and the docs page in the help of create", async () => {
    await run("create", "--help").catch(() => {});

    expect(stdoutText()).toMatchSnapshot();
    expect(
      stdoutText()
        .split("\n")
        .filter((line) => line.length > 80),
    ).toEqual([]);
  });
});
