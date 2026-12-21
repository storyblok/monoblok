import type { StoryUpdate } from "@storyblok/management-api-client";
import { InvalidArgumentError } from "commander";
import { getMapiClient } from "../../api";
import { storyFields } from "../../generated/mapi/resource-fields.gen";
import { EXIT_CODE_USAGE_ERROR } from "../../utils/error/exit-code";
import { CrudError, toCrudError, usageError } from "../../lib/crud/errors";
import type { PathType, Payload } from "../../lib/crud/fields";
import { requestBodies } from "../../lib/crud/request";
import { onceUnlessRejected } from "../../lib/crud/run";
import { targetId } from "../../lib/crud/target";
import type { CrudOperations, CrudResource, HelpExample, Noun } from "../../lib/crud/types";
import { isRecord } from "../../utils/object";
import type { Component } from "../components/constants";
import type { Story } from "./constants";
import { baseFieldName } from "./content-fields";
import type { ComponentSchemas } from "./ref-mapper";
import { fetchAllPages } from "../../utils/pagination";
import { normalizeFullSlug } from "./constants";
import { validateStoryAgainstSchemas } from "./validate-story";

const NOUN: Noun = { singular: "story", plural: "stories" };

export const STORIES_DOCS_URL = "https://www.storyblok.com/docs/tooling/cli/stories";

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

const storyBodies = requestBodies<StoryUpdate>()(
  storyFields,
  {
    meta_data: (value): value is Record<string, unknown> | null =>
      value === null || isRecord(value),
    translated_slugs_attributes: (
      value,
    ): value is NonNullable<StoryUpdate["translated_slugs_attributes"]> | null =>
      value === null || (Array.isArray(value) && value.every(isRecord)),
    content: (value): value is Record<string, unknown> => isRecord(value),
  },
  NOUN,
);

type SchemaFieldType = NonNullable<Component["schema"][string]["type"]>;

/**
 * How `--set` types a value for a block field; JSON for the field types not
 * listed. A number field holds its number as a string, as the editor writes it.
 */
const SET_TYPES: Partial<Record<SchemaFieldType, PathType>> = {
  text: "string",
  textarea: "string",
  markdown: "string",
  datetime: "string",
  option: "string",
  options: "string[]",
  number: "numeric string",
  boolean: "boolean",
};

/** Blocks the space doesn't have, and fields their schemas don't declare, for the error. */
function driftIn(content: unknown, schemas: ComponentSchemas): string[] {
  const { missingSchemas, driftByComponent } = validateStoryAgainstSchemas({ content }, schemas);
  return [
    ...[...missingSchemas].map((block) => `the space has no block "${block}"`),
    ...[...driftByComponent].flatMap(([block, fields]) =>
      [...fields].map((field) => `"${block}" has no field "${field}"`),
    ),
  ];
}

function hasComponent(block: unknown): block is Record<string, unknown> & { component: string } {
  return isRecord(block) && typeof block.component === "string" && block.component !== "";
}

/**
 * The paths of blocks without `component`, at the root of the content or in a
 * blocks field. The Visual Editor can't show such a block, nor pick one again.
 */
function blocksWithoutComponent(
  block: unknown,
  schemas: ComponentSchemas,
  path = "content",
): string[] {
  if (!hasComponent(block)) {
    return [path];
  }
  const schema = schemas[block.component];
  return Object.entries(block).flatMap(([field, value]) =>
    schema?.[baseFieldName(field)]?.type === "bloks" && Array.isArray(value)
      ? value.flatMap((entry, index) =>
          blocksWithoutComponent(entry, schemas, `${path}.${field}.${index}`),
        )
      : [],
  );
}

/** `--language`: one code, as the Management API documents `lang` on a story update. */
function parseLanguage(value: string): string {
  if (value.includes(",")) {
    throw new InvalidArgumentError("Pass one language code.");
  }
  return value;
}

/** `--release`: the ID of a release, so a typo fails before any request. */
function parseReleaseId(value: string): number {
  const id = targetId(value);
  if (id === undefined || id === 0) {
    throw new InvalidArgumentError("Pass the numeric ID of a release.");
  }
  return id;
}

/** A start page's full slug is its folder's, with a trailing `/`, as the API gives it. */
function isStartPage(fullSlug: string): boolean {
  return fullSlug.endsWith("/");
}

/** `blog/hello` as its last segment and the parent folder's full slug, if it has one. */
function splitFullSlug(fullSlug: string): { slug: string; parent?: string } {
  const separator = fullSlug.lastIndexOf("/");
  return separator === -1
    ? { slug: fullSlug }
    : { slug: fullSlug.slice(separator + 1), parent: fullSlug.slice(0, separator) };
}

/** `parent_id` for a story in a folder; none at the root, or in a folder a dry run would create. */
function inFolder(parentId: number | null): { parent_id?: number } {
  return parentId === null ? {} : { parent_id: parentId };
}

const UPDATE_EXAMPLES: readonly HelpExample[] = [
  {
    description: "Rename a story and change its slug",
    command: `storyblok stories update about --set name="About us" --set slug=about-us \\
  --space 12345`,
  },
  {
    description: "Change content fields and publish",
    command: `storyblok stories update home --set content.title="Welcome" \\
  --unset content.legacy --publish --space 12345`,
  },
  {
    description: "Save the stories that mention Vienna, then replace it with Linz",
    command: `storyblok stories find Vienna --space 12345 > vienna.jsonl
jq -c '(.content | .. | strings) |= gsub("Vienna"; "Linz")' vienna.jsonl \\
  | storyblok stories update --space 12345 -`,
  },
];

const DELETE_EXAMPLES: readonly HelpExample[] = [
  {
    description: "Delete two stories, after a prompt",
    command: "storyblok stories delete en/blog/old-post en/blog/another-old-post --space 12345",
  },
  {
    description: "Delete a folder and everything in it, for example in CI",
    command: "storyblok stories delete en/archive --recursive --yes --if-exists --space 12345",
  },
  {
    description: "Save a selection of stories, without folders, preview its delete, then delete it",
    command: `storyblok stories find --starts-with en/blog/ --entry-type story \\
  --publish-status draft --updated ..2024-01-01 --skip-content --space 12345 > selection.jsonl
storyblok stories delete --if-unreferenced --dry-run --space 12345 - < selection.jsonl
storyblok stories delete --if-unreferenced --yes --space 12345 - < selection.jsonl`,
  },
];

/** Page size of the subtree listing and the reference search, the most the API returns. */
const PER_PAGE = 100;

const CREATE_EXAMPLES: readonly HelpExample[] = [
  {
    description: "Create a story",
    command: `storyblok stories create blog/hello-world --set content.component=article \\
  --set content.title="Hello" --space 12345`,
  },
  {
    description: "Create a story and its folders unless it exists, for example in CI",
    command: `storyblok stories create news/2026/launch --parents --if-not-exists \\
  --set content.component=article --space 12345`,
  },
  {
    description: "Copy stories to another space, each folder before the stories in it",
    command: `storyblok stories find --starts-with templates/ --space 111 \\
  | jq -c -s 'sort_by(.full_slug | split("/") | length)[]' \\
  | storyblok stories create --parents --space 222 -`,
  },
];

const GET_EXAMPLES: readonly HelpExample[] = [
  {
    description: "Print a story",
    command: "storyblok stories get blog/hello-world --space 12345",
  },
  {
    description: "Print a few fields of a story",
    command: "storyblok stories get 456 --space 12345 | jq '{id, full_slug, published_at}'",
  },
];

/** An all-digit target that is one story's ID and another's full slug: never a guess. */
function ambiguousTarget(stories: readonly Story[]): CrudError {
  const listed = stories.map(({ id, uuid }) => `${uuid} (ID ${id})`).join(", ");
  return new CrudError(
    `${stories.length} stories match: one by ID, one by full slug. Target one by uuid: ${listed}.`,
  );
}

/** What a folder's delete takes with it, such as ` with 12 stories and 1 folder in it`. */
function describeTaken(taken: readonly Story[]): string {
  const folders = taken.filter((story) => story.is_folder).length;
  const stories = taken.length - folders;
  const counts = [
    stories > 0 && `${stories} ${stories === 1 ? "story" : "stories"}`,
    folders > 0 && `${folders} ${folders === 1 ? "folder" : "folders"}`,
  ].filter(Boolean);
  return counts.length > 0 ? ` with ${counts.join(" and ")} in it` : "";
}

function publishStatus(published: boolean, unpublishedChanges: boolean | null): string {
  if (!published) {
    return "draft";
  }
  return unpublishedChanges ? "published, with unpublished changes" : "published";
}

/**
 * Fields a person reads first; the piped JSON has the whole story. Languages
 * missing from `translated_stories` get no status line: with per-language
 * publishing, unpublishing a translation removes its entry.
 */
function storyView(story: Story): Record<string, unknown> {
  const translations = Object.fromEntries(
    (story.translated_stories ?? []).map((translation) => [
      `status (${translation.lang})`,
      publishStatus(Boolean(translation.published_at), translation.unpublished_changes),
    ]),
  );
  return {
    name: story.name,
    full_slug: story.full_slug,
    id: story.id,
    uuid: story.uuid,
    // A folder is never published, so a status would only read as unpublished work.
    ...(story.is_folder
      ? { folder: true }
      : {
          content_type: story.content?.component,
          status: publishStatus(story.published, story.unpublished_changes),
          ...translations,
        }),
    updated_at: story.updated_at,
  };
}

export const storiesResource: CrudResource<Story> = {
  noun: NOUN,
  fields: storyFields,
  secretFields: [],
  targetDescription: "ID, uuid, or full slug",
  // ADR-0021: a line the next stories command can read, with its staleness check.
  // `is_folder`, so a pipe can leave folders out, such as those `create --parents` made.
  resultFields: ["id", "uuid", "full_slug", "name", "is_folder", "updated_at"],
  lineKeys: ["id", "uuid", "full_slug"],
  targetKey: (target) =>
    UUID.test(target) ? "uuid" : targetId(target) === undefined ? "full_slug" : "id",
  label: (story, taken) =>
    `${story.is_folder ? "folder" : "story"} "${story.full_slug}" (ID ${story.id})${describeTaken(taken)}`,
  createTarget: {
    argument: "full-slug",
    label: "full slug",
    description: "where the story goes, such as blog/hello-world",
    lineKey: "full_slug",
    // ADR-0046: the full slug decides the parent, so a line from another space works, and
    // whether the story is its folder's start page: a full slug that ends in `/`.
    fields: ["slug", "parent_id", "is_startpage"],
    // `group_id` links alternates within the line's own space. The source's publishing times
    // would show the copy as published before, or as scheduled in the Visual Editor.
    dropped: ["group_id", "first_published_at", "publish_at", "expire_at"],
    // The API takes translated slugs only as attributes, and without the source space's IDs.
    fromLine: (line) =>
      Array.isArray(line.translated_slugs) && line.translated_slugs_attributes === undefined
        ? {
            ...line,
            translated_slugs_attributes: line.translated_slugs
              .filter(isRecord)
              .map(({ lang, slug, name }) => ({ lang, slug, name })),
          }
        : line,
  },
  options: {
    create: [
      { flags: "--parents", description: "create missing parent folders" },
      { flags: "--publish", description: "publish each story this run creates" },
    ],
    delete: [
      { flags: "--recursive", description: "delete a folder and everything in it" },
      {
        flags: "--if-unreferenced",
        description: "skip a story that other stories reference, so reruns pass",
      },
    ],
    update: [
      { flags: "--publish", description: "publish each story this run writes" },
      {
        flags: "--language <code>",
        description: "the language to publish; with --publish",
        parse: parseLanguage,
      },
      {
        flags: "--release <id>",
        description: "read and write the content of this release",
        parse: parseReleaseId,
      },
    ],
  },
  view: {
    fields: storyView,
    // A folder's content is a default the API fills in, not something to read.
    body: (story) => (story.is_folder ? {} : { content: story.content }),
  },
  help: {
    docsUrl: STORIES_DOCS_URL,
    examples: {
      get: GET_EXAMPLES,
      create: CREATE_EXAMPLES,
      update: UPDATE_EXAMPLES,
      delete: DELETE_EXAMPLES,
    },
  },
  connect: ({ spaceId, options = {} }) => {
    const client = getMapiClient();
    const path = { space_id: spaceId };
    const publish = options.publish === true;
    const language = typeof options.language === "string" ? options.language : undefined;
    const releaseId = typeof options.release === "number" ? options.release : undefined;
    const recursive = options.recursive === true;
    const ifUnreferenced = options.ifUnreferenced === true;
    const createParents = options.parents === true;
    if (language !== undefined && !publish) {
      throw usageError("--language picks the language to publish: pass --publish with it.");
    }

    /** The space's blocks, listed once per run, when a write first needs them. */
    const blockSchemas = onceUnlessRejected(() =>
      client.components
        .list({ path, throwOnError: true })
        .then(({ data }) =>
          Object.fromEntries(data.components.map(({ name, schema }) => [name, schema])),
        ),
    );

    /** Fails `--language` with a code the space doesn't have, which the API requires. */
    const checkLanguage = onceUnlessRejected(async () => {
      const { data } = await client.spaces.get({ path, throwOnError: true });
      const codes = (data.space.languages ?? []).map(({ code }) => code);
      if (language !== undefined && !codes.includes(language)) {
        const known = codes.map((code) => `"${code}"`).join(", ");
        throw new CrudError(
          `--language: the space has no language "${language}". ${codes.length > 0 ? `Pass one of ${known}.` : "It has no languages besides the default."}`,
          { exitCode: EXIT_CODE_USAGE_ERROR, usage: true, stopsBatch: true },
        );
      }
    });

    const fetchStory = async (id: number, query?: { release_id: number }): Promise<Story> => {
      const { data } = await client.stories.get(id, { path, query, throwOnError: true });
      if (!data.story) {
        throw new CrudError("The Management API answered without the story.", { unexpected: true });
      }
      return data.story;
    };

    const get = async (id: number): Promise<Story> => {
      if (releaseId === undefined) {
        return fetchStory(id);
      }
      try {
        // The story as the release holds it, and that version's `updated_at`.
        return await fetchStory(id, { release_id: releaseId });
      } catch (maybeError) {
        const error = toCrudError(maybeError);
        // The API answers an unknown or deployed release like a missing story.
        if (error.status !== 404 || !(await fetchStory(id).then(Boolean, () => false))) {
          throw maybeError;
        }
        const reason = error.details?.error;
        throw new CrudError(
          typeof reason === "string" ? reason : `The release ${releaseId} doesn't exist.`,
          // Every further story would fail the same way.
          { stopsBatch: true, cause: maybeError },
        );
      }
    };

    /** A story by ID, or `undefined` when the space has none with it. */
    const getIfExists = async (id: number): Promise<Story | undefined> => {
      try {
        const story = await get(id);
        // A story in the trash still answers by ID, with `deleted_at`; listings leave it out.
        return story.deleted_at ? undefined : story;
      } catch (maybeError) {
        if (toCrudError(maybeError).status === 404) {
          return undefined;
        }
        throw maybeError;
      }
    };

    /**
     * The listed story a filter finds. A listing has no `content`, so the
     * caller fetches the story by ID.
     */
    const findListed = async (
      query: { by_uuids: string } | { with_slug: string },
      matches: (story: Story) => boolean,
    ): Promise<Story | undefined> => {
      const { data } = await client.stories.list({ path, query, throwOnError: true });
      return (data.stories ?? []).find(matches);
    };

    const byUuid = async (target: string): Promise<Story | undefined> => {
      // The API matches uuids case-sensitively and keeps them in lowercase.
      const uuid = target.toLowerCase();
      const listed = await findListed({ by_uuids: uuid }, (story) => story.uuid === uuid);
      return listed && get(listed.id);
    };

    const listedBySlug = (target: string) =>
      findListed({ with_slug: target }, (story) => story.full_slug === target);

    const bySlug = async (target: string): Promise<Story | undefined> => {
      const listed = await listedBySlug(target);
      return listed && get(listed.id);
    };

    /** The stories in a folder, at any depth, as listed: without `content`. */
    const subtree = (folder: Story): Promise<Story[]> =>
      fetchAllPages(
        (page) =>
          client.stories.list({
            path,
            query: {
              starts_with: `${normalizeFullSlug(folder.full_slug)}/`,
              per_page: PER_PAGE,
              page,
            },
            throwOnError: true,
          }),
        (data) => data.stories ?? [],
      );

    /**
     * Whether a story outside `stories` references one of them. The API's
     * reference search covers the draft content, nested blocks and rich text
     * included, and leaves out the stories searched for, but not the rest of a
     * chunk's subtree, so those are filtered here.
     */
    const isReferenced = async (
      stories: Story[],
      deleted: ReadonlySet<unknown>,
    ): Promise<boolean> => {
      const uuids = stories.map((story) => story.uuid);
      const searched = new Set(uuids);
      for (let start = 0; start < uuids.length; start += PER_PAGE) {
        for (let page = 1; ; page += 1) {
          const { data } = await client.stories.list({
            path,
            query: {
              reference_search: uuids.slice(start, start + PER_PAGE).join(","),
              reference_search_mode: "any",
              per_page: PER_PAGE,
              page,
            },
            throwOnError: true,
          });
          const referencing = data.stories ?? [];
          // A story this run deleted no longer counts, in a dry run too.
          if (referencing.some((story) => !searched.has(story.uuid) && !deleted.has(story.id))) {
            return true;
          }
          if (referencing.length < PER_PAGE) {
            break;
          }
        }
      }
      return false;
    };

    /**
     * Folder IDs by full slug, kept for the run, with the folders it creates.
     * `null` for a folder a dry run would create.
     */
    const folders = new Map<string, number | null>();
    /** Stories, not folders, a dry run would create: a later line can't go into one. */
    const plannedStories = new Set<string>();

    const createStory = async (payload: Payload, query?: { publish: true }): Promise<Story> => {
      const { data } = await client.stories.create({
        path,
        body: { story: storyBodies.create(payload) },
        query,
        throwOnError: true,
      });
      if (!data.story) {
        throw new CrudError("The Management API answered without the story.", { unexpected: true });
      }
      if (data.story.is_folder) {
        folders.set(data.story.full_slug, data.story.id);
      }
      return data.story;
    };

    type PlaceRun = Parameters<NonNullable<CrudOperations<Story>["placeAt"]>>[2];

    /** The ID of the folder at `fullSlug`, created with `--parents` when missing. */
    const parentFolder = async (fullSlug: string, run: PlaceRun): Promise<number | null> => {
      const known = folders.get(fullSlug);
      if (known !== undefined) {
        return known;
      }
      if (plannedStories.has(fullSlug)) {
        throw new CrudError(`The parent "${fullSlug}" is a story, not a folder.`);
      }
      const listed = await listedBySlug(fullSlug);
      if (listed) {
        if (!listed.is_folder) {
          throw new CrudError(`The parent "${fullSlug}" is a story, not a folder.`);
        }
        folders.set(fullSlug, listed.id);
        return listed.id;
      }
      await run.notFound();
      if (!createParents) {
        throw new CrudError(
          `The parent folder "${fullSlug}" doesn't exist. Pass --parents to create it.`,
        );
      }
      const { slug, parent } = splitFullSlug(fullSlug);
      const parentId = parent === undefined ? null : await parentFolder(parent, run);
      const folder = { name: slug, slug, is_folder: true, ...inFolder(parentId) };
      if (run.dryRun) {
        folders.set(fullSlug, null);
        await run.created(fullSlug, folder);
        return null;
      }
      let created: Story;
      try {
        created = await createStory(folder);
      } catch (maybeError) {
        const error = toCrudError(maybeError);
        throw new CrudError(`Creating the parent folder "${fullSlug}" failed: ${error.message}`, {
          status: error.status,
          details: error.details,
          stopsBatch: error.stopsBatch,
          cause: maybeError,
        });
      }
      await run.created(fullSlug, folder, created);
      return created.id;
    };

    return {
      get,
      delete: async (story) => {
        await client.stories.delete(story.id, { path, throwOnError: true });
      },
      planDelete: async (story, { deleted }) => {
        if (story.is_folder && !recursive) {
          throw new CrudError(
            "The story is a folder. Pass --recursive to delete it and everything in it.",
          );
        }
        // The API deletes a folder's whole subtree, so each story gets a line to find it in the trash by.
        const stories = story.is_folder ? [story, ...(await subtree(story))] : [story];
        if (ifUnreferenced && (await isReferenced(stories, deleted))) {
          return { skip: "referenced" };
        }
        return { records: stories };
      },
      placeAt: async (target, payload, run) => {
        const fail = (message: string) =>
          run.fromFlags ? usageError(message) : new CrudError(message);
        const startPage = isStartPage(target);
        const path = startPage ? target.slice(0, -1) : target;
        if (path.split("/").includes("")) {
          throw fail(
            startPage
              ? "A start page's full slug is its folder's with a trailing /, such as blog/."
              : "The full slug has an empty segment.",
          );
        }
        // A start page goes into the folder its full slug names. The API gives it the folder's slug.
        const { slug } = splitFullSlug(path);
        const parent = startPage ? path : splitFullSlug(path).parent;
        const placed: Payload = {
          ...payload,
          slug,
          name: payload.name ?? slug,
          ...(startPage && { is_startpage: true }),
        };
        // Before any parent folder is created, so a story that fails here leaves none. One the API
        // refuses later leaves the folders this run created, each with its result line.
        if (placed.is_folder !== true && !hasComponent(placed.content)) {
          throw fail("A story that isn't a folder needs content.component.");
        }
        const parentId = parent === undefined ? null : await parentFolder(parent, run);
        if (run.dryRun && placed.is_folder === true) {
          folders.set(target, null);
        } else if (run.dryRun) {
          plannedStories.add(target);
        }
        return { ...placed, ...inFolder(parentId) };
      },
      create: async (payload, target, run) => {
        // A folder has nothing to publish.
        if (!publish || payload.is_folder === true || target === undefined) {
          return createStory(payload);
        }
        // Looked up first: only a story that wasn't there before can be the one this create saved.
        const before = run?.absent ? undefined : await listedBySlug(target);
        try {
          return await createStory(payload, { publish: true });
        } catch (maybeError) {
          const error = toCrudError(maybeError);
          // A taken slug: another writer's story, created after the lookup, isn't this create's.
          const slugTaken = error.status === 422 && error.details?.slug !== undefined;
          if (before || slugTaken || (error.status !== 403 && error.status !== 422)) {
            throw maybeError;
          }
          // A publish refused after the save answers like a refused create.
          const created = await listedBySlug(target).catch(() => undefined);
          if (!created) {
            throw maybeError;
          }
          const reason = error.details?.error;
          // No status: a 403 would stop the run, but the next story can be created.
          throw new CrudError(
            `The story was created (ID ${created.id}) but not published${typeof reason === "string" ? `: ${reason}` : "."}`,
            // As `update` reports a save without a publish.
            { details: { error: reason, draft_saved: true }, cause: maybeError },
          );
        }
      },
      update: async ({ id, updated_at, is_folder }, payload, { force }) => {
        // `updated_at` inside the story: the API refuses the write if the story changed since.
        const story = Object.assign(storyBodies.update(payload), { updated_at });
        // A folder has nothing to publish, and the API would publish every story in it.
        const publishes = publish && !is_folder;
        try {
          const { data } = await client.stories.update(id, {
            path,
            body: { story },
            query: {
              publish: publishes || undefined,
              lang: publishes ? language : undefined,
              release_id: releaseId,
              force_update: force || undefined,
            },
            throwOnError: true,
          });
          if (!data.story) {
            throw new CrudError("The Management API answered without the story.", {
              unexpected: true,
            });
          }
          return data.story;
        } catch (maybeError) {
          const error = toCrudError(maybeError);
          if (error.status === 422 && error.details?.conflict === true) {
            throw new CrudError(
              "The story changed after this run fetched it. Get the story again, then update it.",
              { status: 422, details: error.details, cause: maybeError },
            );
          }
          if (error.details?.draft_saved === true) {
            // Saved, so the next story can be: no status, which would stop the run on a 403.
            const reason = error.details.error;
            throw new CrudError(
              `The story was saved but not published${typeof reason === "string" ? `: ${reason}` : "."}`,
              { details: { error: reason, draft_saved: true }, cause: maybeError },
            );
          }
          throw maybeError;
        }
      },
      staleReason: (story) =>
        releaseId !== undefined && story.release_ids?.includes(releaseId)
          ? "The release already has content for this story, which this record may not include. Pass --force to replace it with the record's."
          : undefined,
      check: async (changes, current) => {
        // The API saves only `content` into a release; any other field would change the story itself.
        const outside = Object.keys(changes).filter((field) => field !== "content");
        if (releaseId !== undefined && outside.length > 0) {
          throw new CrudError(
            `--release writes only content, but ${outside.map((field) => `"${field}"`).join(", ")} would change the story outside the release. Leave it out, or run without --release.`,
          );
        }
        const isFolder = current?.is_folder ?? changes.is_folder === true;
        if (publish && language !== undefined && !isFolder) {
          await checkLanguage();
        }
        // A write without `content` leaves the content as it is, drift and all. A folder's content
        // is no block: the API fills in `{"component":"root"}` where the space has no default.
        if (changes.content === undefined || isFolder) {
          return;
        }
        const schemas = await blockSchemas();
        const unnamedBefore = new Set(blocksWithoutComponent(current?.content, schemas));
        const unnamed = blocksWithoutComponent(changes.content, schemas).filter(
          (path) => !unnamedBefore.has(path),
        );
        if (unnamed.length > 0) {
          // A piped line's `content` replaces the story's whole content.
          throw new CrudError(
            `The content has a block without "component": ${unnamed.join(", ")}. A record's content replaces the story's whole content, so give every block, with its component.`,
          );
        }
        // What the story already has doesn't block an edit next to it.
        const before = new Set(driftIn(current?.content, schemas));
        const added = driftIn(changes.content, schemas).filter((problem) => !before.has(problem));
        if (added.length > 0) {
          throw new CrudError(`The content doesn't fit the space's blocks: ${added.join("; ")}.`);
        }
      },
      pathType: async (parent, key) => {
        const block = isRecord(parent) ? parent.component : undefined;
        if (typeof block !== "string") {
          return undefined;
        }
        const type = (await blockSchemas())[block]?.[baseFieldName(key)]?.type;
        return type === undefined ? undefined : (SET_TYPES[type] ?? "json");
      },
      find: async (target, key, options) => {
        if (key === "id") {
          return getIfExists(Number(target));
        }
        if (key === "uuid") {
          return byUuid(target);
        }
        if (key === "full_slug") {
          return options?.content === false ? listedBySlug(target) : bySlug(target);
        }
        if (UUID.test(target)) {
          return byUuid(target);
        }
        const id = targetId(target);
        if (id === undefined) {
          return bySlug(target);
        }
        // Only a top-level slug can be all digits, so look for both.
        const [byId, listed] = await Promise.all([getIfExists(id), listedBySlug(target)]);
        if (byId && listed && byId.id !== listed.id) {
          throw ambiguousTarget([byId, listed]);
        }
        return byId ?? (listed && get(listed.id));
      },
    };
  },
};
