import { delay, http, HttpResponse } from "msw";
import type { SetupServerApi } from "msw/node";
import { vol } from "memfs";
import { vi } from "vitest";
import type { CompiledMigration } from "@storyblok/schema";
import { DEFAULT_SPACE } from "../../__tests__/helpers";
import { isRecord } from "../../../utils";
import * as filesystem from "../../../utils/filesystem";
import { importUserModuleDefault } from "../../../utils/user-module";

const MAPI = `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}`;
export const MIGRATIONS_DIRECTORY = `.storyblok/migrations/${DEFAULT_SPACE}`;
const JOURNAL_DIRECTORY = `.storyblok/migrations/${DEFAULT_SPACE}/rollbacks`;

export type RemoteStory = {
  id: number;
  name: string;
  slug: string;
  full_slug: string;
  published?: boolean;
  unpublished_changes?: boolean;
  deleted_at?: string | null;
  content: Record<string, unknown>;
};

export type StoryWrite = {
  id: number;
  content: Record<string, unknown>;
  publish: boolean;
  /** Set for a write to a release's version of the story. */
  release?: number;
};

function componentsIn(value: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    value.forEach((item) => componentsIn(item, into));
  } else if (isRecord(value)) {
    if (typeof value.component === "string") into.add(value.component);
    Object.values(value).forEach((item) => componentsIn(item, into));
  }
  return into;
}

/**
 * The `filter_query` clauses the fake understands, matched against the main
 * content as the API does, release listings included.
 */
function matchesFilterQuery(content: Record<string, unknown>, params: URLSearchParams): boolean {
  return [...params].every(([key, value]) => {
    const clause = /^filter_query\[(\w+)\]\[(\w+)\]$/.exec(key);
    if (!clause) return true;
    const [, field, operation] = clause;
    const actual = content[field];
    if (operation === "in") return value.split(",").includes(String(actual));
    if (operation === "is" && value === "not_empty") {
      return actual !== undefined && actual !== null && actual !== "";
    }
    throw new Error(`The fake doesn't support filter_query[${field}][${operation}]=${value}`);
  });
}

export const storyWithCard = (overrides: Partial<RemoteStory> = {}): RemoteStory => ({
  id: 1,
  name: "Home",
  slug: "home",
  full_slug: "home",
  published: false,
  unpublished_changes: false,
  content: {
    _uid: "root",
    component: "page",
    body: [{ _uid: "card-1", component: "card", title: "Hi" }],
  },
  ...overrides,
});

/** A space as the API holds it: a write changes what a later read returns. */
export function createRemoteSpace(server: SetupServerApi) {
  const stories = new Map<number, RemoteStory>();
  /** Each pending release's version of the stories it holds, by release id. */
  const releaseContents = new Map<number, Map<number, Record<string, unknown>>>();
  /** Stories a release holds only to unpublish them, so it has no version of their content. */
  const releaseUnpublishes = new Map<number, Set<number>>();
  /** Every release the space has, deployed ones included; the API lists pending ones only. */
  let releaseRecords: { id: number; name: string; released: boolean }[] = [];
  const asApiRelease = (release: { id: number; name: string; released: boolean }) => ({
    uuid: `release-${release.id}`,
    branches_to_deploy: [],
    created_at: "2026-01-01T00:00:00.000Z",
    ...release,
  });
  server.use(
    http.get(`${MAPI}/releases/:id`, ({ params }) => {
      const release = releaseRecords.find(({ id }) => id === Number(params.id));
      return release
        ? HttpResponse.json({ release: asApiRelease(release) })
        : HttpResponse.json({ error: "Not Found" }, { status: 404 });
    }),
  );
  const holds = (release: number, id: number) =>
    releaseContents.get(release)?.has(id) === true ||
    releaseUnpublishes.get(release)?.has(id) === true;
  const releasesHolding = (id: number) =>
    [...new Set([...releaseContents.keys(), ...releaseUnpublishes.keys()])].filter((release) =>
      holds(release, id),
    );
  const writes: StoryWrite[] = [];
  /** The ids of the stories read one by one, in the order the reads arrived. */
  const reads: number[] = [];
  const concurrency = { reads: 0, maxReads: 0 };
  let readDelay = 0;
  const migrations = new Map<string, CompiledMigration>();
  /** Default exports of `.js` files by file name, as a native import returns them. */
  const jsExports = new Map<string, unknown>();

  vi.spyOn(filesystem, "importModule").mockImplementation(async (file: string) => ({
    default: jsExports.get(file.split("/").pop() ?? ""),
  }));

  // No components by default, so no op is checked against the space's schema.
  server.use(http.get(`${MAPI}/components`, () => HttpResponse.json({ components: [] })));

  vi.mocked(importUserModuleDefault).mockImplementation(async (file) => {
    const id =
      file
        .split("/")
        .pop()
        ?.replace(/\.\w+$/, "") ?? "";
    return migrations.get(id);
  });

  return {
    writes,
    reads,
    /** The most reads that were in flight at once. */
    maxConcurrentReads: () => concurrency.maxReads,
    /** Clears the reads seen so far, so a later command's reads are counted on their own. */
    forgetReads() {
      reads.length = 0;
      concurrency.maxReads = 0;
    },
    /** Each read takes this long to answer, so overlapping reads are observable. */
    delaysReads(ms: number) {
      readDelay = ms;
    },
    story: (id: number) => stories.get(id),
    /** A release's version of a story's content, or `undefined` when the release doesn't hold it. */
    releaseContent: (release: number, id: number) => releaseContents.get(release)?.get(id),
    /**
     * A pending release that holds its own version of a story, as an editor
     * saves it in the release. Register the release with {@link hasReleases} too.
     */
    hasReleaseVersion(release: number, id: number, content: Record<string, unknown>) {
      const held = releaseContents.get(release) ?? new Map<number, Record<string, unknown>>();
      held.set(id, structuredClone(content));
      releaseContents.set(release, held);
    },
    /** A pending release that holds a story only to unpublish it, with no version of its content. */
    unpublishesInRelease(release: number, id: number) {
      releaseUnpublishes.set(release, (releaseUnpublishes.get(release) ?? new Set()).add(id));
    },
    renamesStory(id: number, name: string) {
      const story = stories.get(id);
      if (!story) throw new Error(`No story ${id}`);
      stories.set(id, { ...story, name });
    },
    /** Deploying a release replaces each story's content with the release's version of it. */
    deploysRelease(release: number) {
      for (const [id, content] of releaseContents.get(release) ?? []) {
        const story = stories.get(id);
        if (story)
          stories.set(id, { ...story, content, published: true, unpublished_changes: false });
      }
      releaseContents.delete(release);
      releaseUnpublishes.delete(release);
      releaseRecords = releaseRecords.map((record) =>
        record.id === release ? { ...record, released: true } : record,
      );
    },
    deletesRelease(release: number) {
      releaseContents.delete(release);
      releaseUnpublishes.delete(release);
      releaseRecords = releaseRecords.filter((record) => record.id !== release);
    },
    removesFromRelease(release: number, id: number) {
      releaseContents.get(release)?.delete(id);
    },
    hasMigrations(...entries: [id: string, migration: CompiledMigration][]) {
      for (const [id, migration] of entries) {
        migrations.set(id, migration);
        vol.fromJSON({ [`${MIGRATIONS_DIRECTORY}/${id}.ts`]: "export default {};" });
      }
    },
    /**
     * The space's blocks, which ops are checked against. A field given by name
     * only is a text field, and one given by type only isn't translatable.
     */
    hasBlocks(
      blocks: Record<
        string,
        string[] | Record<string, string | { type: string; translatable?: boolean }>
      >,
    ) {
      const components = Object.entries(blocks).map(([name, fields], id) => {
        const definitions = Array.isArray(fields)
          ? Object.fromEntries(fields.map((field) => [field, "text"]))
          : fields;
        return {
          id: id + 1,
          name,
          schema: Object.fromEntries(
            Object.entries(definitions).map(([field, definition], pos) => [
              field,
              typeof definition === "string" ? { type: definition, pos } : { ...definition, pos },
            ]),
          ),
        };
      });
      server.use(http.get(`${MAPI}/components`, () => HttpResponse.json({ components })));
    },
    /** A content migration in a `.js` file, which a migration function could also be. */
    hasJsContentMigration(id: string, migration: CompiledMigration) {
      migrations.set(id, migration);
      jsExports.set(`${id}.js`, migration);
      vol.fromJSON({ [`${MIGRATIONS_DIRECTORY}/${id}.js`]: "export default {};" });
    },
    hasMigrationFunction(file: string, migrate: (block: Record<string, unknown>) => unknown) {
      jsExports.set(file, migrate);
      vol.fromJSON({ [`${MIGRATIONS_DIRECTORY}/${file}`]: "export default () => {};" });
    },
    /** A rollback file with these lines; a string is written as it is. */
    hasRollbackFile(name: string, ...stories: (Record<string, unknown> | string)[]) {
      vol.fromJSON({
        [`${MIGRATIONS_DIRECTORY}/rollbacks/${name}.jsonl`]: stories
          .map((story) => (typeof story === "string" ? story : JSON.stringify(story)))
          .join("\n"),
      });
    },
    hasStories(...entries: RemoteStory[]) {
      for (const story of entries) stories.set(story.id, story);
      server.use(
        http.get(`${MAPI}/stories`, ({ request }) => {
          const params = new URL(request.url).searchParams;
          const component = params.get("contain_component");
          const startsWith = params.get("starts_with");
          const inRelease = params.get("in_release");
          const matching = [...stories.values()].filter(
            (story) =>
              (!component || componentsIn(story.content).has(component)) &&
              (!startsWith || story.full_slug.startsWith(startsWith)) &&
              (!inRelease || holds(Number(inRelease), story.id)) &&
              matchesFilterQuery(story.content, params),
          );
          return HttpResponse.json(
            { stories: matching.map(({ content: _content, ...rest }) => rest) },
            { headers: { Total: String(matching.length), "Per-Page": "100" } },
          );
        }),
        http.get(`${MAPI}/stories/:id`, async ({ params, request }) => {
          const id = Number(params.id);
          reads.push(id);
          concurrency.reads++;
          concurrency.maxReads = Math.max(concurrency.maxReads, concurrency.reads);
          await delay(readDelay);
          concurrency.reads--;
          const story = stories.get(id);
          if (!story) return HttpResponse.json({ error: "Not Found" }, { status: 404 });
          // Like the API, a story the release doesn't hold comes back with its main content.
          const release = new URL(request.url).searchParams.get("release_id");
          const content = release ? releaseContents.get(Number(release))?.get(id) : undefined;
          return HttpResponse.json({
            story: {
              ...story,
              content: content ?? story.content,
              release_ids: releasesHolding(id),
            },
          });
        }),
      );
    },
    hasReleases(...releases: { id: number; name: string; released: boolean }[]) {
      releaseRecords = releases;
      server.use(
        http.get(`${MAPI}/releases`, () =>
          HttpResponse.json({
            releases: releaseRecords.filter((release) => !release.released).map(asApiRelease),
          }),
        ),
      );
    },
    /** `onWrite` runs before each write lands, to observe what a run did up to that point. */
    canUpdateStories(onWrite?: (id: number, release?: number) => void) {
      server.use(
        http.put(`${MAPI}/stories/:id`, async ({ request, params }) => {
          const body = await request.json();
          if (!isRecord(body) || !isRecord(body.story) || !isRecord(body.story.content)) {
            return HttpResponse.json({ error: "Bad Request" }, { status: 400 });
          }
          const content = body.story.content;
          const id = Number(params.id);
          if (stories.get(id)?.deleted_at) {
            return HttpResponse.json({ error: "Not Found" }, { status: 404 });
          }
          const query = new URL(request.url).searchParams;
          const publish = query.get("publish") === "true";
          const release = query.get("release_id");
          onWrite?.(id, release ? Number(release) : undefined);
          // Like the API, every write applies the name to the story itself, a release's write too.
          const named = stories.get(id);
          if (named && typeof body.story.name === "string") {
            stories.set(id, { ...named, name: body.story.name });
          }
          if (release) {
            writes.push({ id, content, publish, release: Number(release) });
            // Like the API, a write adds a story the release doesn't hold yet to it.
            const held = releaseContents.get(Number(release)) ?? new Map();
            held.set(id, content);
            releaseContents.set(Number(release), held);
            return HttpResponse.json({ story: { id, ...body.story } });
          }
          writes.push({ id, content, publish });
          const story = stories.get(id);
          if (story) {
            stories.set(id, {
              ...story,
              content,
              published: story.published === true || publish,
              unpublished_changes: !publish && story.published === true,
            });
          }
          return HttpResponse.json({ story: { id, ...body.story } });
        }),
      );
    },
    /**
     * The API saves the draft of a write that also publishes, then refuses to
     * publish it, as it does when the content breaks a field's validation.
     */
    failsToPublishStories(message: string) {
      server.use(
        http.put(`${MAPI}/stories/:id`, async ({ request, params }) => {
          const body = await request.json();
          const id = Number(params.id);
          const story = stories.get(id);
          if (story && isRecord(body) && isRecord(body.story) && isRecord(body.story.content)) {
            stories.set(id, {
              ...story,
              content: body.story.content,
              unpublished_changes: story.published === true,
            });
          }
          if (new URL(request.url).searchParams.get("publish") === "true") {
            return HttpResponse.json({ error: message }, { status: 422 });
          }
          return HttpResponse.json({ story: { id } });
        }),
      );
    },
    failsToUpdateStories() {
      server.use(
        http.put(`${MAPI}/stories/:id`, () =>
          HttpResponse.json({ error: "Unprocessable Entity" }, { status: 422 }),
        ),
      );
    },
    editsStory(id: number, edit: (content: Record<string, unknown>) => void) {
      const story = stories.get(id);
      if (!story) throw new Error(`No story ${id}`);
      const content = structuredClone(story.content);
      edit(content);
      stories.set(id, { ...story, content, unpublished_changes: story.published === true });
    },
    deletesStory(id: number) {
      stories.delete(id);
    },
    /** A trashed story: the API still returns it, with `deleted_at` set, but refuses writes to it. */
    trashesStory(id: number) {
      const story = stories.get(id);
      if (!story) throw new Error(`No story ${id}`);
      stories.set(id, { ...story, deleted_at: "2026-01-02T00:00:00.000Z" });
    },
    failsToReadStory(id: number) {
      server.use(
        http.get(`${MAPI}/stories/${id}`, () =>
          HttpResponse.json({ error: "Internal Server Error" }, { status: 500 }),
        ),
      );
    },
    failsToListReleases() {
      server.use(
        http.get(`${MAPI}/releases`, () =>
          HttpResponse.json({ error: "Forbidden" }, { status: 403 }),
        ),
      );
    },
  };
}

export const journalEntries = (): Record<string, unknown>[] =>
  Object.entries(vol.toJSON())
    .filter(
      ([file, body]) =>
        file.includes(JOURNAL_DIRECTORY) &&
        file.endsWith(".json") &&
        !file.endsWith(".patches.json") &&
        body !== null,
    )
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, body]) => JSON.parse(String(body)));
