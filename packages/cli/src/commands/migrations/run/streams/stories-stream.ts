import { pipeline, Readable, Transform } from "node:stream";
import type { Sema } from "async-sema";
import { fetchStories, fetchStory } from "../../../stories/actions";
import type { StoriesQueryParams, Story } from "../../../stories/constants";
import { handleAPIError, toError } from "../../../../utils/error";
import { getLogger } from "../../../../lib/logger/logger";
import { createPipelineBackpressureLock } from "../../../../utils/backpressure-lock";
import { ERROR_CODES, type FailedStory } from "../constants";
import { isFatalCredentialError } from "../../../../utils/error/api-error";

/**
 * CLI-level migration filter params. Includes the ad-hoc input `componentName`,
 * which is transformed into the API query shape ({@link StoriesQueryParams})
 * before any request is made. The scope flags (`--starts-with`, `--query`) are
 * already in wire shape by then — the command builds them with
 * `buildStoryScopeParams`.
 */
export type MigrationStoriesParams = StoriesQueryParams & {
  componentName?: string;
};

/**
 * Iterator that fetches stories
 */
export async function* storiesIterator(
  spaceId: string,
  params?: MigrationStoriesParams,
  onTotal?: (total: number) => void,
) {
  try {
    let perPage = 500;

    // Strip the CLI-only input and map it onto the API query shape.
    const { componentName, ...rest } = params ?? {};
    const transformedParams: StoriesQueryParams = { ...rest };

    // Component filter -> `contain_component`.
    if (componentName) {
      transformedParams.contain_component = componentName;
    }

    // Fetch first page to get total pages
    const result = await fetchStories(spaceId, {
      ...transformedParams,
      per_page: perPage,
      page: 1,
      story_only: true,
    });
    getLogger().info(`Fetched stories page 1 of ${perPage}`);

    if (!result) {
      return;
    }

    const { headers } = result;
    const total = Number(headers.get("Total"));
    perPage = Number(headers.get("Per-Page"));
    const totalPages = Math.ceil(Number(total) / perPage);

    if (onTotal) {
      onTotal(total);
    }

    for (let page = 1; page <= totalPages; page++) {
      const result = await fetchStories(spaceId, {
        ...transformedParams,
        per_page: perPage,
        page,
        story_only: true,
      });
      getLogger().info(`Fetched stories page ${page} of ${perPage}`);

      if (!result) {
        return;
      }

      const { stories } = result;
      for (const story of stories) {
        yield story;
      }
    }
  } catch (error) {
    handleAPIError("pull_stories", error as Error);
  }
}

/**
 * Given a stream of stories, fetches the content for each story and streams the full story.
 * This is necessary because the content is not included in the stories stream.
 * A story that can't be fetched is reported through `onError` and skipped, so
 * it doesn't stop the remaining stories from being migrated. An error that
 * would fail every remaining story too (e.g. revoked credentials) stops the run.
 */
class StoriesStream extends Transform {
  private semaphore: Sema;

  constructor(
    private spaceId: string,
    private onProgress?: () => void,
    private onError?: (failedStory: FailedStory) => void,
  ) {
    super({
      objectMode: true,
    });

    this.semaphore = createPipelineBackpressureLock();
  }

  async _transform(
    chunk: Omit<Story, "content">,
    _encoding: string,
    callback: (error?: Error | null, data?: any) => void,
  ) {
    try {
      await this.semaphore.acquire();
      const story = await fetchStory(this.spaceId, chunk.id.toString());
      if (!story) {
        throw new Error("The API returned no story");
      }
      this.push(story);
      this.onProgress?.();
      getLogger().info("Fetched story", { storyId: chunk.id });
      callback();
    } catch (maybeError) {
      const error = toError(maybeError);
      getLogger().error(error.message, {
        storyId: chunk.id,
        storyName: chunk.name,
        error,
        errorCode: ERROR_CODES.MIGRATION_STORY_FETCH_ERROR,
      });
      this.onError?.({ storyId: chunk.id, name: chunk.name, full_slug: chunk.full_slug, error });
      callback(isFatalCredentialError(error) ? error : null);
    } finally {
      this.semaphore.release();
    }
  }

  _flush(callback: (error?: Error | null) => void) {
    // Process any remaining stories in the batch
    this.semaphore.drain().then(() => {
      callback();
    });
  }
}

/**
 * Creates a stream of stories
 */
export const createStoriesStream = async ({
  spaceId,
  params,
  onTotal,
  onProgress,
  onError,
}: {
  spaceId: string;
  params: MigrationStoriesParams;
  onTotal: (total: number) => void;
  onProgress: () => void;
  onError?: (failedStory: FailedStory) => void;
}): Promise<Readable> => {
  const iterator = storiesIterator(spaceId, params, onTotal);
  const listStoriesStream = Readable.from(iterator);
  return pipeline(listStoriesStream, new StoriesStream(spaceId, onProgress, onError), (err) => {
    if (err) {
      getLogger().error(err.message, {
        error: err,
        errorCode: ERROR_CODES.MIGRATION_CREATE_STORIES_PIPELINE_ERROR,
      });
    }
  });
};
