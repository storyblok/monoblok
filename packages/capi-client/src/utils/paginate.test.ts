import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { setupServer } from "msw/node";
import { delay, http, HttpResponse } from "msw";
import type { CacheProvider } from "../index";
import { ClientError, createApiClient, PaginationError } from "../index";
import { createMemoryCacheProvider } from "./cache";

const STORIES_URL = "https://api.storyblok.com/v2/cdn/stories";

const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const makeStory = (id: number) => ({
  id,
  uuid: `uuid-${id}`,
  name: `Story ${id}`,
  slug: `story-${id}`,
  full_slug: `story-${id}`,
  content: { _uid: `uid-${id}`, component: "page" },
});

type MockSpaceOptions = {
  storyCount: number;
  cv?: number;
  /** Omits the `Total` header, as some proxies strip it. */
  omitTotal?: boolean;
  /** Serves at most this many stories per page, whatever `per_page` asks for. */
  maxPerPage?: number;
  failPage?: { page: number; status: number };
};

/** Serves `storyCount` stories, paginated like the Content Delivery API. */
const mockStories = ({
  storyCount,
  cv = 100,
  omitTotal = false,
  maxPerPage = Infinity,
  failPage,
}: MockSpaceOptions) => {
  const requests: URLSearchParams[] = [];
  server.use(
    http.get(STORIES_URL, ({ request }) => {
      const params = new URL(request.url).searchParams;
      requests.push(params);
      const page = Number(params.get("page") ?? 1);
      const perPage = Math.min(Number(params.get("per_page") ?? 25), maxPerPage);

      if (failPage?.page === page) {
        return HttpResponse.json({ error: "Failed" }, { status: failPage.status });
      }

      const stories = Array.from({ length: storyCount }, (_, index) => makeStory(index + 1)).slice(
        (page - 1) * perPage,
        page * perPage,
      );
      const headers: Record<string, string> = { "per-page": String(perPage) };
      if (!omitTotal) {
        headers.total = String(storyCount);
      }
      return HttpResponse.json({ stories, cv: Number(params.get("cv") ?? cv) }, { headers });
    }),
  );
  return requests;
};

/** Serves two links pages. The edge redirects any `cv` but the current one. */
const mockLinksEdge = (edge: { currentCv: number }) => {
  server.use(
    http.get("https://api.storyblok.com/v2/cdn/links", ({ request }) => {
      const url = new URL(request.url);
      const page = url.searchParams.get("page");
      if (url.searchParams.get("cv") !== String(edge.currentCv)) {
        url.searchParams.set("cv", String(edge.currentCv));
        return HttpResponse.redirect(url.toString(), 301);
      }
      return HttpResponse.json(
        { links: { [`link-${page}`]: { id: Number(page), uuid: `link-${page}` } } },
        { headers: { total: "2", "per-page": "1" } },
      );
    }),
  );
};

const collect = async <T>(iterable: AsyncIterable<T>): Promise<T[]> => {
  const items: T[] = [];
  for await (const item of iterable) {
    items.push(item);
  }
  return items;
};

const createClient = (config: Parameters<typeof createApiClient>[0] = { accessToken: "token" }) =>
  createApiClient({ retry: { limit: 0 }, ...config });

/** A cache provider that stores entries as JSON, as Redis or KV providers do. */
const createSerializingCacheProvider = (): CacheProvider => {
  const memory = createMemoryCacheProvider();
  const roundTrip = <T>(value: T): T => value && JSON.parse(JSON.stringify(value));
  return {
    get: async (key) => roundTrip(await memory.get(key)),
    set: (key, entry) => memory.set(key, roundTrip(entry)),
    flush: () => memory.flush(),
  };
};

/** A cache provider whose reads reject once `failReads` is set. */
const createFailingCacheProvider = (readError: unknown) => {
  const state = { failReads: false };
  const provider: CacheProvider = {
    get: async () => {
      if (state.failReads) {
        throw readError;
      }
      return undefined;
    },
    set: async () => {},
    flush: async () => {},
  };
  return { provider, state };
};

describe("stories.iterate()", () => {
  it("should yield every story across all pages", async () => {
    const requests = mockStories({ storyCount: 5 });
    const client = createClient();

    const stories = await collect(client.stories.iterate({ query: { per_page: 2 } }));

    expect(stories.map((story) => story.id)).toEqual([1, 2, 3, 4, 5]);
    expect(requests.map((params) => params.get("page"))).toEqual(["1", "2", "3"]);
  });

  it("should stop at a short page when the API reports no total", async () => {
    const requests = mockStories({ storyCount: 5, omitTotal: true });
    const client = createClient();

    const stories = await collect(client.stories.iterate({ query: { per_page: 2 } }));

    expect(stories).toHaveLength(5);
    expect(requests).toHaveLength(3);
  });

  it("should request one extra empty page when the last page is full and no total is reported", async () => {
    const requests = mockStories({ storyCount: 4, omitTotal: true });
    const client = createClient();

    const stories = await collect(client.stories.iterate({ query: { per_page: 2 } }));

    expect(stories).toHaveLength(4);
    expect(requests).toHaveLength(3);
  });

  it("should read every page when a serializing cache serves pages the API capped below per_page", async () => {
    mockStories({ storyCount: 450, maxPerPage: 100 });
    const client = createClient({
      accessToken: "token",
      cache: { provider: createSerializingCacheProvider() },
    });
    await collect(client.stories.iterate({ query: { per_page: 200 } }));

    const stories = await collect(client.stories.iterate({ query: { per_page: 200 } }));

    expect(stories).toHaveLength(450);
  });

  it("should filter every page by the query the walk started with", async () => {
    const requests = mockStories({ storyCount: 4 });
    const client = createClient();
    const options = { query: { per_page: 2, starts_with: "news/" } };

    const walk = client.stories.iterate(options);
    options.query.starts_with = "events/";
    await collect(walk);

    expect(requests.map((params) => params.get("starts_with"))).toEqual(["news/", "news/"]);
  });

  it("should start at the page given in the query", async () => {
    mockStories({ storyCount: 5 });
    const client = createClient();

    const stories = await collect(client.stories.iterate({ query: { per_page: 2, page: 2 } }));

    expect(stories.map((story) => story.id)).toEqual([3, 4, 5]);
  });

  it("should yield nothing for an empty space", async () => {
    const requests = mockStories({ storyCount: 0 });
    const client = createClient();

    const stories = await collect(client.stories.iterate());

    expect(stories).toEqual([]);
    expect(requests).toHaveLength(1);
  });

  it("should pin later pages to the cv of the first page", async () => {
    const requests = mockStories({ storyCount: 6, cv: 100 });
    // A publish observed mid-walk moves the client's tracked cv.
    server.use(
      http.get(`${STORIES_URL}/other`, () => HttpResponse.json({ story: makeStory(99), cv: 200 })),
    );
    const client = createClient();

    const walk = client.stories.iterate({ query: { per_page: 2 } });
    await walk.next();
    await client.stories.get("other");
    await collect(walk);

    expect(requests.map((params) => params.get("page"))).toEqual(["1", "2", "3"]);
    expect(requests[requests.length - 1]?.get("cv")).toBe("100");
  });

  it("should pin later pages to the cv of the first page when the cache is off", async () => {
    const requests = mockStories({ storyCount: 4, cv: 100 });
    const client = createClient({ accessToken: "token", cache: false });

    await collect(client.stories.iterate({ query: { per_page: 2 } }));

    expect(requests.map((params) => params.get("cv"))).toEqual([null, "100"]);
  });

  it("should not pin draft pages to a cv", async () => {
    const requests = mockStories({ storyCount: 4 });
    const client = createClient();

    await collect(client.stories.iterate({ query: { per_page: 2, version: "draft" } }));

    expect(requests.every((params) => !params.has("cv"))).toBe(true);
  });

  it("should not pin pages to a cv when cv handling is manual", async () => {
    const requests = mockStories({ storyCount: 4 });
    const client = createClient({ accessToken: "token", cache: { cv: "manual" } });

    await collect(client.stories.iterate({ query: { per_page: 2 } }));

    expect(requests.every((params) => !params.has("cv"))).toBe(true);
  });

  it("should throw a PaginationError that resumes the walk at the failed page", async () => {
    mockStories({ storyCount: 6, cv: 100, failPage: { page: 2, status: 401 } });
    const client = createClient();
    const received: number[] = [];

    const error = await (async () => {
      for await (const story of client.stories.iterate({ query: { per_page: 2 } })) {
        received.push(story.id);
      }
    })().catch((error: unknown) => error);

    expect(received).toEqual([1, 2]);
    expect(error).toBeInstanceOf(PaginationError);
    expect(error).toBeInstanceOf(ClientError);
    expect(error).toMatchObject({
      reason: "request",
      page: 2,
      resumePage: 2,
      cv: 100,
      response: { status: 401 },
    });
    expect((error as PaginationError).message).toMatch(/^Page 2 failed: HTTP 401/);
    expect((error as PaginationError).cause).toBeInstanceOf(ClientError);

    mockStories({ storyCount: 6, cv: 100 });
    const { resumePage, cv } = error as PaginationError;
    const resumed = await collect(
      client.stories.iterate({ query: { per_page: 2, page: resumePage, cv } }),
    );
    expect(resumed.map((story) => story.id)).toEqual([3, 4, 5, 6]);
  });

  it("should include the API's explanation in a failed page's message", async () => {
    server.use(
      http.get(STORIES_URL, () =>
        HttpResponse.json(
          { error: "The per_page parameter should not exceed 100." },
          { status: 422 },
        ),
      ),
    );
    const client = createClient();

    const error = await collect(client.stories.iterate({ query: { per_page: 101 } })).catch(
      (error: unknown) => error,
    );

    expect(error).toMatchObject({
      message: expect.stringContaining("The per_page parameter should not exceed 100."),
    });
  });

  it("should keep the access token out of a timed-out page's message", async () => {
    server.use(
      http.get(STORIES_URL, async () => {
        await delay(200);
        return HttpResponse.json({ stories: [] });
      }),
    );
    const client = createClient({ accessToken: "secret-preview-token", timeout: 20 });

    const error = await collect(client.stories.iterate()).catch((error: unknown) => error);

    expect(error).toBeInstanceOf(PaginationError);
    expect((error as PaginationError).message).not.toContain("secret-preview-token");
  });

  it("should send the default page size when the query sets none", async () => {
    const requests = mockStories({ storyCount: 3 });
    const client = createClient();

    await collect(client.stories.iterate());

    expect(requests[0]?.get("per_page")).toBe("25");
  });

  it("should fail with a restart from the first page when a later page leaves the pinned cv", async () => {
    // The edge redirects a `cv` it no longer holds to the current one.
    server.use(
      http.get(STORIES_URL, ({ request }) => {
        const page = Number(new URL(request.url).searchParams.get("page"));
        return HttpResponse.json(
          { stories: [makeStory(page)], cv: page === 1 ? 100 : 200 },
          { headers: { total: "3", "per-page": "1" } },
        );
      }),
    );
    const client = createClient();
    const received: number[] = [];

    const error = await (async () => {
      for await (const story of client.stories.iterate({ query: { per_page: 1 } })) {
        received.push(story.id);
      }
    })().catch((error: unknown) => error);

    expect(received).toEqual([1]);
    expect(error).toBeInstanceOf(PaginationError);
    expect(error).toMatchObject({
      reason: "snapshot-changed",
      page: 2,
      resumePage: 1,
      cv: 200,
    });
  });

  it("should throw the original error when the caller's signal aborts", async () => {
    mockStories({ storyCount: 6 });
    const client = createClient();
    const controller = new AbortController();

    const error = await (async () => {
      for await (const _story of client.stories.iterate({
        query: { per_page: 2 },
        signal: controller.signal,
      })) {
        controller.abort();
      }
    })().catch((error: unknown) => error);

    expect(error).not.toBeInstanceOf(ClientError);
    expect(error).toMatchObject({ name: "AbortError" });
  });

  it("should stop when the caller's signal aborts while pages come from the cache", async () => {
    mockStories({ storyCount: 6 });
    const client = createClient();
    await collect(client.stories.iterate({ query: { per_page: 2 } }));
    const controller = new AbortController();
    const received: number[] = [];

    const error = await (async () => {
      for await (const story of client.stories.iterate({
        query: { per_page: 2 },
        signal: controller.signal,
      })) {
        received.push(story.id);
        controller.abort();
      }
    })().catch((error: unknown) => error);

    expect(received).toEqual([1]);
    expect(error).toMatchObject({ name: "AbortError" });
  });

  it("should throw a PaginationError with the failed page when a request gets no response", async () => {
    server.use(
      http.get(STORIES_URL, ({ request }) => {
        const page = new URL(request.url).searchParams.get("page");
        if (page === "2") {
          return HttpResponse.error();
        }
        return HttpResponse.json(
          { stories: [makeStory(1), makeStory(2)], cv: 100 },
          { headers: { total: "4", "per-page": "2" } },
        );
      }),
    );
    const client = createClient();

    const error = await collect(client.stories.iterate({ query: { per_page: 2 } })).catch(
      (error: unknown) => error,
    );

    expect(error).toBeInstanceOf(PaginationError);
    expect(error).toMatchObject({ reason: "request", page: 2, cv: 100, response: { status: 0 } });
    expect((error as PaginationError).cause).toMatchObject({ cause: expect.any(Error) });
  });

  it("should restart from page 1 when a resumed walk's cv is no longer served", async () => {
    // The edge redirects a `cv` it no longer holds to the current one.
    server.use(
      http.get(STORIES_URL, ({ request }) => {
        const page = Number(new URL(request.url).searchParams.get("page"));
        return HttpResponse.json(
          { stories: [makeStory(page)], cv: 200 },
          { headers: { total: "4", "per-page": "1" } },
        );
      }),
    );
    const client = createClient();

    const error = await collect(
      client.stories.iterate({ query: { per_page: 1, page: 3, cv: 100 } }),
    ).catch((error: unknown) => error);

    expect(error).toBeInstanceOf(PaginationError);
    expect(error).toMatchObject({ page: 3, resumePage: 1, cv: 200 });
  });

  it("should report the caller's cv for resuming when cv handling is manual", async () => {
    mockStories({ storyCount: 6, failPage: { page: 2, status: 500 } });
    const client = createClient({ accessToken: "token", cache: { cv: "manual" } });

    const error = await collect(client.stories.iterate({ query: { per_page: 2, cv: 100 } })).catch(
      (error: unknown) => error,
    );

    expect(error).toMatchObject({ reason: "request", resumePage: 2, cv: 100 });
  });

  it("should let a stale-while-revalidate cache refresh the pages it walked", async () => {
    const requests = mockStories({ storyCount: 4 });
    server.use(
      http.get(STORIES_URL, async () => {
        if (requests.length >= 2) {
          // Outlasts the walk, so revalidation is still in flight when it ends.
          await delay(50);
        }
        return undefined;
      }),
    );
    const onRevalidationError = vi.fn();
    const client = createClient({
      accessToken: "token",
      cache: { strategy: "swr", onRevalidationError },
    });

    await collect(client.stories.iterate({ query: { per_page: 2 } }));
    await collect(client.stories.iterate({ query: { per_page: 2 } }));

    await vi.waitFor(() => expect(requests).toHaveLength(4));
    await delay(100);
    expect(onRevalidationError).not.toHaveBeenCalled();
  });

  it("should not request another page when the loop breaks", async () => {
    const requests = mockStories({ storyCount: 4 });
    const client = createClient();

    for await (const _story of client.stories.iterate({ query: { per_page: 1 } })) {
      break;
    }
    await delay(20);

    expect(requests).toHaveLength(1);
  });

  it("should keep the resumed cv when the resumed walk's first page fails", async () => {
    mockStories({ storyCount: 6, cv: 100, failPage: { page: 3, status: 500 } });
    const client = createClient();

    const error = await collect(
      client.stories.iterate({ query: { per_page: 1, page: 3, cv: 100 } }),
    ).catch((error: unknown) => error);

    expect(error).toBeInstanceOf(PaginationError);
    expect(error).toMatchObject({ reason: "request", page: 3, cv: 100 });
  });

  it("should pin the served cv when a walk from page 1 is given a cv the API doesn't serve", async () => {
    const requests: URLSearchParams[] = [];
    server.use(
      http.get(STORIES_URL, ({ request }) => {
        const params = new URL(request.url).searchParams;
        requests.push(params);
        const page = Number(params.get("page"));
        // Served as if redirected to the current cv, whatever cv was requested.
        return HttpResponse.json(
          { stories: [makeStory(page)], cv: 200 },
          { headers: { total: "2", "per-page": "1" } },
        );
      }),
    );
    const client = createClient();

    const stories = await collect(
      client.stories.iterate({ query: { per_page: 1, cv: 1791792409312 } }),
    );

    expect(stories.map((story) => story.id)).toEqual([1, 2]);
    expect(requests[1]?.get("cv")).toBe("200");
  });

  it("should keep walking when the API caps the page size below the requested per_page", async () => {
    const API_PAGE_SIZE_LIMIT = 2;
    server.use(
      http.get(STORIES_URL, ({ request }) => {
        const page = Number(new URL(request.url).searchParams.get("page"));
        const stories = [1, 2, 3, 4, 5]
          .slice((page - 1) * API_PAGE_SIZE_LIMIT, page * API_PAGE_SIZE_LIMIT)
          .map(makeStory);
        return HttpResponse.json({ stories, cv: 100 }, { headers: { total: "5" } });
      }),
    );
    const client = createClient();

    const stories = await collect(client.stories.iterate({ query: { per_page: 10 } }));

    expect(stories.map((story) => story.id)).toEqual([1, 2, 3, 4, 5]);
  });

  it("should fail with a PaginationError when a page has no items", async () => {
    server.use(http.get(STORIES_URL, () => HttpResponse.json({ cv: 100 })));
    const client = createClient();

    const error = await collect(client.stories.iterate()).catch((error: unknown) => error);

    expect(error).toBeInstanceOf(PaginationError);
    expect(error).toMatchObject({ reason: "invalid-response", page: 1 });
  });

  it("should fail with a PaginationError when a page isn't valid JSON", async () => {
    server.use(
      http.get(
        STORIES_URL,
        () =>
          new HttpResponse("<html></html>", { headers: { "content-type": "application/json" } }),
      ),
    );
    const client = createClient();

    const error = await collect(client.stories.iterate()).catch((error: unknown) => error);

    expect(error).toBeInstanceOf(PaginationError);
    expect(error).toMatchObject({ reason: "invalid-response", page: 1 });
  });

  it("should fail with a PaginationError when a page repeats the previous one", async () => {
    // An endpoint that ignores `page` and reports no total would otherwise never end.
    const requests: URLSearchParams[] = [];
    server.use(
      http.get(STORIES_URL, ({ request }) => {
        requests.push(new URL(request.url).searchParams);
        return HttpResponse.json({ stories: [makeStory(1), makeStory(2)], cv: 100 });
      }),
    );
    const client = createClient();

    const error = await collect(client.stories.iterate({ query: { per_page: 2 } })).catch(
      (error: unknown) => error,
    );

    expect(error).toBeInstanceOf(PaginationError);
    expect(error).toMatchObject({ reason: "invalid-response", page: 2 });
    expect(requests).toHaveLength(2);
  });

  it("should keep walking when a page starts with the same story as the previous page", async () => {
    server.use(
      http.get(STORIES_URL, ({ request }) => {
        const page = new URL(request.url).searchParams.get("page");
        const stories = page === "1" ? [makeStory(1), makeStory(2)] : [makeStory(1), makeStory(3)];
        return HttpResponse.json(
          { stories, cv: 100 },
          { headers: { total: "4", "per-page": "2" } },
        );
      }),
    );
    const client = createClient();

    const stories = await collect(client.stories.iterate({ query: { per_page: 2 } }));

    expect(stories.map((story) => story.id)).toEqual([1, 2, 1, 3]);
  });

  it("should throw a PaginationError that resumes the walk when the cache provider fails", async () => {
    mockStories({ storyCount: 4, cv: 100 });
    const cacheError = new Error("Cache unavailable");
    const { provider, state } = createFailingCacheProvider(cacheError);
    const client = createClient({ accessToken: "token", cache: { provider } });
    const received: number[] = [];

    const error = await (async () => {
      for await (const story of client.stories.iterate({ query: { per_page: 2 } })) {
        received.push(story.id);
        state.failReads = true;
      }
    })().catch((error: unknown) => error);

    expect(received).toEqual([1, 2]);
    expect(error).toBeInstanceOf(PaginationError);
    expect(error).toMatchObject({
      reason: "request",
      page: 2,
      resumePage: 2,
      cv: 100,
      response: { status: 0 },
    });
    expect((error as PaginationError).message).toBe("Page 2 failed: Cache unavailable");
    expect((error as PaginationError).cause).toMatchObject({ cause: cacheError });
  });

  it("should throw the abort reason when the cache provider fails after the caller's signal aborts", async () => {
    mockStories({ storyCount: 4 });
    const controller = new AbortController();
    const { provider, state } = createFailingCacheProvider(
      new DOMException("This operation was aborted", "AbortError"),
    );
    const client = createClient({ accessToken: "token", cache: { provider } });

    const error = await (async () => {
      for await (const _story of client.stories.iterate({
        query: { per_page: 1 },
        signal: controller.signal,
      })) {
        controller.abort();
        state.failReads = true;
      }
    })().catch((error: unknown) => error);

    expect(error).not.toBeInstanceOf(ClientError);
    expect(error).toMatchObject({ name: "AbortError" });
  });

  it("should throw a TypeError for resolve_links without inlineLinks", () => {
    const client = createClient();

    expect(() =>
      // @ts-expect-error `resolve_links` needs `inlineLinks`.
      client.stories.iterate({ query: { resolve_links: "url" } }),
    ).toThrow(TypeError);
  });

  it("should accept resolve_links with inlineLinks", () => {
    const client = createApiClient({ accessToken: "token", inlineLinks: true });

    expect(() => client.stories.iterate({ query: { resolve_links: "url" } })).not.toThrow();
  });

  it("should treat an empty resolve_relations as unset", () => {
    const client = createClient();

    expect(() =>
      // @ts-expect-error `resolve_relations` needs `inlineRelations`.
      client.stories.iterate({ query: { resolve_relations: "" } }),
    ).not.toThrow();
  });

  it("should throw a TypeError for resolve_relations without inlineRelations", () => {
    const client = createClient();

    expect(() =>
      // @ts-expect-error `resolve_relations` needs `inlineRelations`.
      client.stories.iterate({ query: { resolve_relations: "page.author" } }),
    ).toThrow(TypeError);
  });

  it("should not abort the revalidation of a cached page when the loop breaks", async () => {
    const requests = mockStories({ storyCount: 2 });
    server.use(
      http.get(STORIES_URL, async () => {
        if (requests.length > 2) {
          await delay(20);
        }
        return undefined;
      }),
    );
    const onRevalidationError = vi.fn();
    const client = createClient({
      accessToken: "token",
      cache: { strategy: "swr", onRevalidationError },
    });
    await collect(client.stories.iterate({ query: { per_page: 1 } }));

    for await (const _story of client.stories.iterate({ query: { per_page: 1 } })) {
      break;
    }

    await vi.waitFor(() => expect(requests).toHaveLength(3));
    await delay(50);
    expect(onRevalidationError).not.toHaveBeenCalled();
  });
});

describe("stories.pages()", () => {
  it("should yield one envelope per page with its position in the walk", async () => {
    mockStories({ storyCount: 3 });
    const client = createClient();

    const pages = await collect(client.stories.pages({ query: { per_page: 2 } }));

    expect(pages.map(({ page, perPage, total }) => ({ page, perPage, total }))).toEqual([
      { page: 1, perPage: 2, total: 3 },
      { page: 2, perPage: 2, total: 3 },
    ]);
    expect(pages.map((page) => page.data?.stories.map((story) => story.id))).toEqual([[1, 2], [3]]);
    expect(pages[0]?.response.status).toBe(200);
  });

  it("should end with the failed page's envelope", async () => {
    mockStories({ storyCount: 6, failPage: { page: 2, status: 401 } });
    const client = createClient();

    const pages = await collect(client.stories.pages({ query: { per_page: 2 } }));

    expect(pages).toHaveLength(2);
    expect(pages[1]).toMatchObject({ page: 2, response: { status: 401 } });
    expect(pages[1]?.data).toBeUndefined();
    expect(pages[1]?.error).toBeInstanceOf(PaginationError);
  });

  it("should throw a PaginationError for a failed page with throwOnError", async () => {
    mockStories({ storyCount: 6, failPage: { page: 2, status: 401 } });
    const client = createClient({ accessToken: "token", throwOnError: true });
    const pageNumbers: number[] = [];

    const error = await (async () => {
      for await (const page of client.stories.pages({ query: { per_page: 2 } })) {
        pageNumbers.push(page.page);
      }
    })().catch((error: unknown) => error);

    expect(pageNumbers).toEqual([1]);
    expect(error).toBeInstanceOf(PaginationError);
    expect(error).toMatchObject({ page: 2 });
  });

  it("should keep walking when the caller empties a page's stories", async () => {
    mockStories({ storyCount: 4 });
    const client = createClient();
    const pageNumbers: number[] = [];

    for await (const page of client.stories.pages({ query: { per_page: 2 } })) {
      pageNumbers.push(page.page);
      page.data?.stories.splice(0);
    }

    expect(pageNumbers).toEqual([1, 2]);
  });

  it("should end with the failed page's envelope when the cache provider fails", async () => {
    mockStories({ storyCount: 4 });
    const cacheError = new Error("Cache unavailable");
    const { provider, state } = createFailingCacheProvider(cacheError);
    const client = createClient({ accessToken: "token", cache: { provider } });
    const pages = [];

    for await (const page of client.stories.pages({ query: { per_page: 2 } })) {
      pages.push(page);
      state.failReads = true;
    }

    expect(pages).toHaveLength(2);
    expect(pages[1]).toMatchObject({ page: 2, data: undefined, response: { status: 0 } });
    expect(pages[1]?.error).toBeInstanceOf(PaginationError);
    expect(pages[1]?.error).toMatchObject({
      reason: "request",
      resumePage: 2,
      cause: { cause: cacheError },
    });
  });

  it("should throw a PaginationError when the cache provider fails with throwOnError", async () => {
    mockStories({ storyCount: 4 });
    const cacheError = new Error("Cache unavailable");
    const { provider, state } = createFailingCacheProvider(cacheError);
    const client = createClient({ accessToken: "token", throwOnError: true, cache: { provider } });
    const pageNumbers: number[] = [];

    const error = await (async () => {
      for await (const page of client.stories.pages({ query: { per_page: 2 } })) {
        pageNumbers.push(page.page);
        state.failReads = true;
      }
    })().catch((error: unknown) => error);

    expect(pageNumbers).toEqual([1]);
    expect(error).toBeInstanceOf(PaginationError);
    expect(error).toMatchObject({ reason: "request", page: 2, cause: { cause: cacheError } });
  });

  it("should not fetch a page before it is requested", async () => {
    const requests = mockStories({ storyCount: 4 });
    const client = createClient();

    const walk = client.stories.pages({ query: { per_page: 2 } });
    await walk.next();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(requests).toHaveLength(1);
    await walk.return();
  });

  it("should throw the abort reason when the caller's signal aborts with throwOnError", async () => {
    mockStories({ storyCount: 4 });
    const client = createClient();
    const controller = new AbortController();

    const walk = client.stories.pages({
      query: { per_page: 2 },
      signal: controller.signal,
      throwOnError: true,
    });
    await walk.next();
    controller.abort();

    await expect(walk.next()).rejects.toMatchObject({ name: "AbortError" });
  });

  it("should stop when the caller's signal aborts", async () => {
    mockStories({ storyCount: 4 });
    const client = createClient();
    const controller = new AbortController();

    const walk = client.stories.pages({ query: { per_page: 2 }, signal: controller.signal });
    const first = await walk.next();
    controller.abort();
    const pages = await collect(walk);

    expect(first.value?.error).toBeUndefined();
    expect(pages).toHaveLength(1);
    expect(pages[0]?.error).toBeInstanceOf(PaginationError);
    expect(pages[0]?.error).toMatchObject({ reason: "request", resumePage: 2 });
  });
});

describe("links.iterate()", () => {
  it("should switch on pagination and yield each link", async () => {
    const requests: URLSearchParams[] = [];
    server.use(
      http.get("https://api.storyblok.com/v2/cdn/links", ({ request }) => {
        const params = new URL(request.url).searchParams;
        requests.push(params);
        const uuid = `link-${params.get("page")}`;
        return HttpResponse.json(
          { links: { [uuid]: { id: Number(params.get("page")), uuid } } },
          { headers: { total: "2", "per-page": "1" } },
        );
      }),
    );
    const client = createClient();

    const links = await collect(client.links.iterate({ query: { per_page: 1 } }));

    expect(links.map((link) => link.uuid)).toEqual(["link-1", "link-2"]);
    expect(requests.every((params) => params.get("paginated") === "1")).toBe(true);
  });

  it("should request 1000 links per page when the query sets no per_page", async () => {
    const perPages: (string | null)[] = [];
    server.use(
      http.get("https://api.storyblok.com/v2/cdn/links", ({ request }) => {
        perPages.push(new URL(request.url).searchParams.get("per_page"));
        return HttpResponse.json({ links: {} }, { headers: { total: "0" } });
      }),
    );
    const client = createClient();

    await collect(client.links.iterate());

    expect(perPages).toEqual(["1000"]);
  });

  it("should filter every page by the query the walk started with", async () => {
    const startsWith: (string | null)[] = [];
    server.use(
      http.get("https://api.storyblok.com/v2/cdn/links", ({ request }) => {
        const params = new URL(request.url).searchParams;
        startsWith.push(params.get("starts_with"));
        const uuid = `link-${params.get("page")}`;
        return HttpResponse.json(
          { links: { [uuid]: { id: Number(params.get("page")), uuid } } },
          { headers: { total: "2", "per-page": "1" } },
        );
      }),
    );
    const client = createClient();
    const options = { query: { per_page: 1, starts_with: "news/" } };

    for await (const _link of client.links.iterate(options)) {
      options.query.starts_with = "events/";
    }

    expect(startsWith).toEqual(["news/", "news/"]);
  });

  it.each([true, false])(
    "should complete a restarted walk after content was published mid-walk (story read first: %s)",
    async (readsStory) => {
      let currentCv = 100;
      server.use(
        http.get("https://api.storyblok.com/v2/cdn/links", ({ request }) => {
          const url = new URL(request.url);
          // The edge redirects a `cv` it no longer holds to the current one.
          if (url.searchParams.get("cv") !== String(currentCv)) {
            url.searchParams.set("cv", String(currentCv));
            return HttpResponse.redirect(url.toString(), 301);
          }
          const page = url.searchParams.get("page");
          const uuid = `link-${page}`;
          return HttpResponse.json(
            { links: { [uuid]: { id: Number(page), uuid } } },
            { headers: { total: "2", "per-page": "1" } },
          );
        }),
        http.get(`${STORIES_URL}/:slug`, () =>
          HttpResponse.json({ story: makeStory(99), cv: currentCv }),
        ),
      );
      const client = createClient();
      if (readsStory) {
        await client.stories.get("home");
      }

      const walk = client.links.pages({ query: { per_page: 1 } });
      await walk.next();
      currentCv = 200;
      const [failed] = await collect(walk);
      expect(failed?.error).toBeInstanceOf(PaginationError);

      const links = await collect(client.links.iterate({ query: { per_page: 1 } }));
      expect(links.map((link) => link.uuid)).toEqual(["link-1", "link-2"]);
    },
  );

  it("should complete a walk of another client sharing the cache provider after a walk failed on a publish", async () => {
    const edge = { currentCv: 100 };
    mockLinksEdge(edge);
    const provider = createMemoryCacheProvider();
    const failingClient = createClient({ accessToken: "token", cache: { provider } });
    const walk = failingClient.links.pages({ query: { per_page: 1 } });
    await walk.next();
    edge.currentCv = 200;
    const [failed] = await collect(walk);
    expect(failed?.error).toMatchObject({ reason: "snapshot-changed" });

    const otherClient = createClient({ accessToken: "token", cache: { provider } });
    const links = await collect(otherClient.links.iterate({ query: { per_page: 1 } }));

    expect(links.map((link) => link.uuid)).toEqual(["link-1", "link-2"]);
  });

  it("should not teach a links-only app a cv through a restarted walk", async () => {
    let currentCv = 100;
    const linkCvs: (string | null)[] = [];
    server.use(
      http.get("https://api.storyblok.com/v2/cdn/links", ({ request }) => {
        const url = new URL(request.url);
        linkCvs.push(url.searchParams.get("cv"));
        if (url.searchParams.get("cv") !== String(currentCv)) {
          url.searchParams.set("cv", String(currentCv));
          return HttpResponse.redirect(url.toString(), 301);
        }
        const page = url.searchParams.get("page");
        return HttpResponse.json(
          { links: { [`link-${page}`]: { id: Number(page), uuid: `link-${page}` } } },
          { headers: { total: "2", "per-page": "1" } },
        );
      }),
    );
    const client = createClient();
    const walk = client.links.pages({ query: { per_page: 1 } });
    await walk.next();
    currentCv = 200;
    await collect(walk);
    await collect(client.links.iterate({ query: { per_page: 1 } }));

    linkCvs.length = 0;
    await client.links.list({ query: { starts_with: "blog/" } });

    expect(linkCvs[0]).toBeNull();
  });

  it("should complete a links-only walk restarted past page 1 after a publish", async () => {
    let currentCv = 100;
    server.use(
      http.get("https://api.storyblok.com/v2/cdn/links", ({ request }) => {
        const url = new URL(request.url);
        if (url.searchParams.get("cv") !== String(currentCv)) {
          url.searchParams.set("cv", String(currentCv));
          return HttpResponse.redirect(url.toString(), 301);
        }
        const page = url.searchParams.get("page");
        return HttpResponse.json(
          { links: { [`link-${page}`]: { id: Number(page), uuid: `link-${page}` } } },
          { headers: { total: "3", "per-page": "1" } },
        );
      }),
    );
    const client = createClient();
    const query = { per_page: 1, page: 2 };
    const walk = client.links.pages({ query });
    await walk.next();
    currentCv = 200;
    const [failed] = await collect(walk);
    expect(failed?.error).toMatchObject({ reason: "snapshot-changed", resumePage: 2 });

    const links = await collect(client.links.iterate({ query }));

    expect(links.map((link) => link.uuid)).toEqual(["link-2", "link-3"]);
  });

  it("should complete every later walk of a links-only app after a walk failed on a publish", async () => {
    const edge = { currentCv: 100 };
    mockLinksEdge(edge);
    const client = createClient();
    const query = { per_page: 1 };
    const walk = client.links.pages({ query });
    await walk.next();
    edge.currentCv = 200;
    await collect(walk);
    const walkLinks = async () =>
      (await collect(client.links.iterate({ query }))).map((link) => link.uuid);

    const sequential = [await walkLinks(), await walkLinks(), await walkLinks()];
    const concurrent = await Promise.all([walkLinks(), walkLinks()]);

    expect([...sequential, ...concurrent]).toEqual(Array(5).fill(["link-1", "link-2"]));
  });

  it("should send the known cv on a restarted walk once a newer one was learned", async () => {
    let currentCv = 100;
    const firstPageCvs: (string | null)[] = [];
    server.use(
      http.get("https://api.storyblok.com/v2/cdn/links", ({ request }) => {
        const url = new URL(request.url);
        const page = url.searchParams.get("page");
        if (page === "1") {
          firstPageCvs.push(url.searchParams.get("cv"));
        }
        // The edge still holds cv 200 and redirects any other cv but the current one.
        const cv = url.searchParams.get("cv");
        if (cv !== String(currentCv) && cv !== "200") {
          url.searchParams.set("cv", String(currentCv));
          return HttpResponse.redirect(url.toString(), 301);
        }
        return HttpResponse.json(
          { links: { [`link-${page}`]: { id: Number(page), uuid: `link-${page}` } } },
          { headers: { total: "2", "per-page": "1" } },
        );
      }),
      http.get(`${STORIES_URL}/:slug`, ({ request }) => {
        const url = new URL(request.url);
        if (url.searchParams.get("cv") !== String(currentCv)) {
          url.searchParams.set("cv", String(currentCv));
          return HttpResponse.redirect(url.toString(), 301);
        }
        return HttpResponse.json({ story: makeStory(99), cv: currentCv });
      }),
    );
    const client = createClient();
    await client.stories.get("home");
    const walk = client.links.pages({ query: { per_page: 1 } });
    await walk.next();
    currentCv = 200;
    await collect(walk);
    currentCv = 300;
    await client.stories.get("about");

    firstPageCvs.length = 0;
    await collect(client.links.pages({ query: { per_page: 1 } }));

    expect(firstPageCvs[0]).toBe("300");
  });

  it("should notice a publish mid-walk when a serializing cache provider serves the first page", async () => {
    let currentCv = 100;
    server.use(
      http.get("https://api.storyblok.com/v2/cdn/links", ({ request }) => {
        const url = new URL(request.url);
        // The edge redirects any `cv` but the current one.
        if (url.searchParams.get("cv") !== String(currentCv)) {
          url.searchParams.set("cv", String(currentCv));
          return HttpResponse.redirect(url.toString(), 301);
        }
        const uuid = `link-${url.searchParams.get("page")}@${currentCv}`;
        return HttpResponse.json(
          { links: { [uuid]: { id: 1, uuid } } },
          { headers: { total: "2", "per-page": "1" } },
        );
      }),
    );
    const client = createClient({
      accessToken: "token",
      cache: { provider: createSerializingCacheProvider() },
    });
    for await (const _page of client.links.pages({ query: { per_page: 1 } })) {
      break;
    }

    const walk = client.links.pages({ query: { per_page: 1 } });
    const first = await walk.next();
    currentCv = 200;
    const [second] = await collect(walk);

    expect(first.value?.data?.links).toHaveProperty(["link-1@100"]);
    expect(second?.error).toMatchObject({ reason: "snapshot-changed", resumePage: 1 });
  });

  it("should pin later pages to the cv in the first page's URL", async () => {
    const requests: URLSearchParams[] = [];
    server.use(
      http.get("https://api.storyblok.com/v2/cdn/links", ({ request }) => {
        const params = new URL(request.url).searchParams;
        requests.push(params);
        const uuid = `link-${params.get("page")}`;
        return HttpResponse.json(
          { links: { [uuid]: { id: Number(params.get("page")), uuid } } },
          { headers: { total: "2", "per-page": "1" } },
        );
      }),
      // Redirects to the cv current when each story is read.
      http.get(`${STORIES_URL}/:slug`, ({ request, params }) => {
        const cv = params.slug === "before" ? 100 : 200;
        const url = new URL(request.url);
        if (url.searchParams.get("cv") !== String(cv)) {
          url.searchParams.set("cv", String(cv));
          return HttpResponse.redirect(url.toString(), 301);
        }
        return HttpResponse.json({ story: makeStory(99), cv });
      }),
    );
    const client = createClient();
    await client.stories.get("before");

    const walk = client.links.pages({ query: { per_page: 1 } });
    await walk.next();
    // A publish observed mid-walk moves the client's tracked cv.
    await client.stories.get("after");
    await collect(walk);

    expect(requests.map((params) => params.get("cv"))).toEqual(["100", "100"]);
  });
});

describe("datasources.iterate()", () => {
  it("should yield each data source across pages", async () => {
    server.use(
      http.get("https://api.storyblok.com/v2/cdn/datasources", ({ request }) => {
        const page = Number(new URL(request.url).searchParams.get("page"));
        return HttpResponse.json(
          { datasources: [{ id: page, name: `Datasource ${page}`, slug: `ds-${page}` }] },
          { headers: { total: "2", "per-page": "1" } },
        );
      }),
    );
    const client = createClient();

    const datasources = await collect(client.datasources.iterate({ query: { per_page: 1 } }));

    expect(datasources.map((datasource) => datasource.id)).toEqual([1, 2]);
  });

  it("should resume a walk whose cached first page is stale after a publish", async () => {
    // The edge never redirects `/cdn/datasources` to the current `cv`: it keeps serving the bare
    // first page it cached before the publish and answers any other URL from the origin.
    const STALE_CV = 95;
    const CURRENT_CV = 101;
    server.use(
      http.get("https://api.storyblok.com/v2/cdn/datasources", ({ request }) => {
        const params = new URL(request.url).searchParams;
        const page = Number(params.get("page"));
        const cv = page === 1 && !params.has("cv") ? STALE_CV : CURRENT_CV;
        return HttpResponse.json(
          { datasources: [{ id: page, name: `Datasource ${page}@${cv}`, slug: `ds-${page}` }], cv },
          { headers: { total: "2", "per-page": "1" } },
        );
      }),
    );
    const query = { per_page: 1 };

    const error = await collect(createClient().datasources.iterate({ query })).catch(
      (error: unknown) => error,
    );
    const { resumePage, cv } = error as PaginationError;
    const datasources = await collect(
      createClient().datasources.iterate({ query: { ...query, page: resumePage, cv } }),
    );

    expect(error).toMatchObject({ reason: "snapshot-changed", resumePage: 1, cv: CURRENT_CV });
    expect(datasources.map((datasource) => datasource.name)).toEqual([
      "Datasource 1@101",
      "Datasource 2@101",
    ]);
  });
});

describe("datasourceEntries.iterate()", () => {
  it("should yield each data source entry across pages", async () => {
    server.use(
      http.get("https://api.storyblok.com/v2/cdn/datasource_entries", ({ request }) => {
        const page = Number(new URL(request.url).searchParams.get("page"));
        return HttpResponse.json(
          { datasource_entries: [{ id: page, name: `entry-${page}`, value: `${page}` }] },
          { headers: { total: "2", "per-page": "1" } },
        );
      }),
    );
    const client = createClient();

    const entries = await collect(
      client.datasourceEntries.iterate({ query: { datasource: "colors", per_page: 1 } }),
    );

    expect(entries.map((entry) => entry.id)).toEqual([1, 2]);
  });
});
