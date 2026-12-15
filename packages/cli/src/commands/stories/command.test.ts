import { stripVTControlCharacters } from "node:util";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { resetLogger } from "../../lib/logger/logger";
import { resetReporter } from "../../lib/reporter/reporter";
import "./index";
import { storiesCommand } from "./command";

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
  updated_at: string;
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
};

const spaceError = () =>
  api.spaceStatus === 200
    ? undefined
    : HttpResponse.json({ error: "Nope" }, { status: api.spaceStatus });

const server = setupServer(
  http.get(
    BASE,
    () => spaceError() ?? HttpResponse.json({ space: { id: Number(SPACE), name: "QA" } }),
  ),
  http.get(`${BASE}/stories`, ({ request }) => {
    const error = spaceError();
    if (error) {
      return error;
    }
    const query = new URL(request.url).searchParams;
    const slug = query.get("with_slug");
    const uuids = query.get("by_uuids")?.split(",");
    const stories = api.stories
      .filter((story) => slug === null || story.full_slug === slug)
      .filter((story) => uuids === undefined || uuids.includes(story.uuid))
      .map(({ content: _content, ...listed }) => listed);
    return HttpResponse.json({ stories });
  }),
  http.get(`${BASE}/stories/:id`, ({ params }) => {
    const error = spaceError();
    if (error) {
      return error;
    }
    const story = api.stories.find((candidate) => candidate.id === Number(params.id));
    return story
      ? HttpResponse.json({ story })
      : HttpResponse.json({ error: "Not found" }, { status: 404 });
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

describe("stories get", () => {
  beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
  beforeEach(() => {
    resetLogger();
    resetReporter();
    nextId = 1;
    api.stories = [];
    api.spaceStatus = 200;
    api.requests = [];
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
    expect(api.requests).toContain(`/v1/spaces/${SPACE}/stories?by_uuids=${story.uuid}`);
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
