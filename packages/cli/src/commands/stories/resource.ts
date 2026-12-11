import { getMapiClient } from "../../api";
import { storyFields } from "../../generated/mapi/resource-fields.gen";
import { CrudError, toCrudError } from "../../lib/crud/errors";
import { targetId } from "../../lib/crud/target";
import type { CrudResource, HelpExample, Noun } from "../../lib/crud/types";
import type { Story } from "./constants";

const NOUN: Noun = { singular: "story", plural: "stories" };

export const STORIES_DOCS_URL = "https://www.storyblok.com/docs/tooling/cli/stories";

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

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

function publishStatus(published: boolean, unpublishedChanges: boolean | null): string {
  if (!published) {
    return "draft";
  }
  return unpublishedChanges ? "published, with unpublished changes" : "published";
}

/**
 * Fields a person reads first; the piped JSON has the whole story. With
 * per-language publishing, `translated_stories` holds an entry only for a
 * published translation: unpublishing one removes its entry, so an unpublished
 * language gets no status line.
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
  // No `list`: `find` lists stories (ADR-0040).
  columns: [],
  view: {
    fields: storyView,
    // A folder's content is a default the API fills in, not something to read.
    body: (story) => (story.is_folder ? {} : { content: story.content }),
  },
  help: { docsUrl: STORIES_DOCS_URL, examples: { get: GET_EXAMPLES } },
  connect: ({ spaceId }) => {
    const client = getMapiClient();
    const path = { space_id: spaceId };

    const get = async (id: number): Promise<Story> => {
      const { data } = await client.stories.get(id, { path, throwOnError: true });
      if (!data.story) {
        throw new CrudError("The Management API answered without the story.", { unexpected: true });
      }
      return data.story;
    };

    /** A story by ID, or `undefined` when the space has none with it. */
    const getIfExists = async (id: number): Promise<Story | undefined> => {
      try {
        return await get(id);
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

    const notAttached = (): never => {
      // Only `get` is attached to `stories`; the other verbs bring their own operations.
      throw new CrudError("This stories command is not available yet.", { unexpected: true });
    };

    return {
      listAll: notAttached,
      get,
      create: notAttached,
      update: notAttached,
      delete: notAttached,
      checkSpace: async () => {
        await client.spaces.get({ path, throwOnError: true });
      },
      find: async (target) => {
        if (UUID.test(target)) {
          // The API matches uuids case-sensitively and keeps them in lowercase.
          const uuid = target.toLowerCase();
          const listed = await findListed({ by_uuids: uuid }, (story) => story.uuid === uuid);
          return listed && get(listed.id);
        }
        const bySlug = (story: Story) => story.full_slug === target;
        const id = targetId(target);
        if (id === undefined) {
          const listed = await findListed({ with_slug: target }, bySlug);
          return listed && get(listed.id);
        }
        // Only a top-level slug can be all digits, so look for both.
        const [byId, listed] = await Promise.all([
          getIfExists(id),
          findListed({ with_slug: target }, bySlug),
        ]);
        if (byId && listed && byId.id !== listed.id) {
          throw ambiguousTarget([byId, listed]);
        }
        return byId ?? (listed && get(listed.id));
      },
    };
  },
};
