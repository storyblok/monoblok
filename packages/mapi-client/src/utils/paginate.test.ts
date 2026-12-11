import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { setupServer } from "msw/node";
import { delay, http, HttpResponse } from "msw";
import { ClientError, createManagementApiClient, PaginationError } from "../index";

const SPACE_URL = "https://mapi.storyblok.com/v1/spaces/:space_id";

const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

type MockListOptions = {
  path: string;
  key: string;
  itemCount: number;
  /** Omits the `Total` header, as some proxies strip it. */
  omitTotal?: boolean;
  /** Omits the `Per-Page` header. */
  omitPerPage?: boolean;
  /** Serves at most this many items per page, whatever `per_page` asks for. */
  maxPerPage?: number;
  failPage?: { page: number; status: number };
};

/** Serves `itemCount` items, paginated like the Management API. */
const mockList = ({
  path,
  key,
  itemCount,
  omitTotal = false,
  omitPerPage = false,
  maxPerPage = Infinity,
  failPage,
}: MockListOptions) => {
  const requests: { spaceId: string; params: URLSearchParams }[] = [];
  server.use(
    http.get(`${SPACE_URL}/${path}`, ({ request, params: pathParams }) => {
      const params = new URL(request.url).searchParams;
      requests.push({ spaceId: String(pathParams.space_id), params });
      const page = Number(params.get("page") ?? 1);
      const perPage = Math.min(Number(params.get("per_page") ?? 25), maxPerPage);

      if (failPage?.page === page) {
        return HttpResponse.json({ error: "Failed" }, { status: failPage.status });
      }

      const items = Array.from({ length: itemCount }, (_, index) => ({
        id: index + 1,
        name: `Item ${index + 1}`,
      })).slice((page - 1) * perPage, page * perPage);
      const headers: Record<string, string> = {};
      if (!omitPerPage) {
        headers["per-page"] = String(perPage);
      }
      if (!omitTotal) {
        headers.total = String(itemCount);
      }
      return HttpResponse.json({ [key]: items }, { headers });
    }),
  );
  return requests;
};

const collect = async <T>(iterable: AsyncIterable<T>): Promise<T[]> => {
  const items: T[] = [];
  for await (const item of iterable) {
    items.push(item);
  }
  return items;
};

const createClient = (config: { throwOnError?: boolean; spaceId?: number } = {}) =>
  createManagementApiClient({
    personalAccessToken: "token",
    spaceId: 123,
    rateLimit: false,
    retry: { limit: 0 },
    ...config,
  });

describe("stories.iterate()", () => {
  it("should yield every story across all pages", async () => {
    const requests = mockList({ path: "stories", key: "stories", itemCount: 5 });
    const client = createClient();

    const stories = await collect(client.stories.iterate({ query: { per_page: 2 } }));

    expect(stories.map((story) => story.id)).toEqual([1, 2, 3, 4, 5]);
    expect(requests.map(({ params }) => params.get("page"))).toEqual(["1", "2", "3"]);
  });

  it("should walk the space given as a path override", async () => {
    const requests = mockList({ path: "stories", key: "stories", itemCount: 3 });
    const client = createClient();

    await collect(client.stories.iterate({ query: { per_page: 2 }, path: { space_id: 456 } }));

    expect(requests.map(({ spaceId }) => spaceId)).toEqual(["456", "456"]);
  });

  it("should throw a PaginationError that resumes the walk at the failed page", async () => {
    mockList({
      path: "stories",
      key: "stories",
      itemCount: 6,
      failPage: { page: 2, status: 401 },
    });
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
    expect(error).toMatchObject({ reason: "request", page: 2, response: { status: 401 } });
    expect((error as PaginationError).message).toMatch(/^Page 2 failed: HTTP 401/);
    expect((error as PaginationError).cause).toBeInstanceOf(ClientError);

    mockList({ path: "stories", key: "stories", itemCount: 6 });
    const { resumePage } = error as PaginationError;
    const resumed = await collect(
      client.stories.iterate({ query: { per_page: 2, page: resumePage } }),
    );
    expect(resumed.map((story) => story.id)).toEqual([3, 4, 5, 6]);
  });

  it("should include the API's explanation in a failed page's message", async () => {
    server.use(
      http.get(`${SPACE_URL}/stories`, () =>
        HttpResponse.json({ error: "You hit the limit of 1000 items per page." }, { status: 422 }),
      ),
    );
    const client = createClient();

    const error = await collect(client.stories.iterate()).catch((error: unknown) => error);

    expect(error).toMatchObject({
      message: expect.stringContaining("You hit the limit of 1000 items per page."),
    });
  });

  it("should throw the original error when the caller's signal aborts", async () => {
    mockList({ path: "stories", key: "stories", itemCount: 6 });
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

  it("should throw a PaginationError with the failed page when a request gets no response", async () => {
    server.use(
      http.get(`${SPACE_URL}/stories`, ({ request }) => {
        if (new URL(request.url).searchParams.get("page") === "2") {
          return HttpResponse.error();
        }
        return HttpResponse.json(
          { stories: [{ id: 1 }, { id: 2 }] },
          { headers: { total: "4", "per-page": "2" } },
        );
      }),
    );
    const client = createClient();

    const error = await collect(client.stories.iterate({ query: { per_page: 2 } })).catch(
      (error: unknown) => error,
    );

    expect(error).toBeInstanceOf(PaginationError);
    expect(error).toMatchObject({ reason: "request", page: 2, response: { status: 0 } });
    expect((error as PaginationError).cause).toMatchObject({ cause: expect.any(Error) });
  });

  it("should keep walking when the API caps the page size below the requested per_page", async () => {
    const API_PAGE_SIZE_LIMIT = 2;
    server.use(
      http.get(`${SPACE_URL}/stories`, ({ request }) => {
        const page = Number(new URL(request.url).searchParams.get("page"));
        const stories = [1, 2, 3, 4, 5]
          .slice((page - 1) * API_PAGE_SIZE_LIMIT, page * API_PAGE_SIZE_LIMIT)
          .map((id) => ({ id }));
        return HttpResponse.json({ stories }, { headers: { total: "5" } });
      }),
    );
    const client = createClient();

    const stories = await collect(client.stories.iterate({ query: { per_page: 10 } }));

    expect(stories.map((story) => story.id)).toEqual([1, 2, 3, 4, 5]);
  });

  it("should fail with a PaginationError when a page has no items", async () => {
    server.use(http.get(`${SPACE_URL}/datasources`, () => HttpResponse.json({})));
    const client = createClient();

    const error = await collect(client.datasources.iterate()).catch((error: unknown) => error);

    expect(error).toBeInstanceOf(PaginationError);
    expect(error).toMatchObject({ reason: "invalid-response", page: 1 });
  });

  it("should fail with a PaginationError when a page repeats the previous one", async () => {
    // An endpoint that ignores `page` and reports no total would otherwise never end.
    const requests: URLSearchParams[] = [];
    server.use(
      http.get(`${SPACE_URL}/stories`, ({ request }) => {
        requests.push(new URL(request.url).searchParams);
        return HttpResponse.json({ stories: [{ id: 1 }, { id: 2 }] });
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
      http.get(`${SPACE_URL}/stories`, ({ request }) => {
        const page = new URL(request.url).searchParams.get("page");
        const stories = page === "1" ? [{ id: 1 }, { id: 2 }] : [{ id: 1 }, { id: 3 }];
        return HttpResponse.json({ stories }, { headers: { total: "4", "per-page": "2" } });
      }),
    );
    const client = createClient();

    const stories = await collect(client.stories.iterate({ query: { per_page: 2 } }));

    expect(stories.map((story) => story.id)).toEqual([1, 2, 1, 3]);
  });

  it("should throw a PaginationError when a page can't be requested", async () => {
    const client = createClient({ spaceId: undefined });

    const error = await collect(client.stories.iterate()).catch((error: unknown) => error);

    expect(error).toBeInstanceOf(PaginationError);
    expect(error).toMatchObject({ reason: "request", page: 1, response: { status: 0 } });
    expect((error as PaginationError).message).toMatch(/^Page 1 failed: Missing space_id/);
    expect((error as PaginationError).cause).toMatchObject({ cause: expect.any(Error) });
  });

  it("should not request another page when the loop breaks", async () => {
    const requests = mockList({ path: "stories", key: "stories", itemCount: 4 });
    const client = createClient();

    for await (const _story of client.stories.iterate({ query: { per_page: 1 } })) {
      break;
    }
    await delay(20);

    expect(requests).toHaveLength(1);
  });

  it("should stop at a short page when the API reports no total", async () => {
    const requests = mockList({ path: "stories", key: "stories", itemCount: 5, omitTotal: true });
    const client = createClient();

    const stories = await collect(client.stories.iterate({ query: { per_page: 2 } }));

    expect(stories).toHaveLength(5);
    expect(requests).toHaveLength(3);
  });

  it("should request one extra empty page when the last page is full and no total is reported", async () => {
    const requests = mockList({ path: "stories", key: "stories", itemCount: 4, omitTotal: true });
    const client = createClient();

    const stories = await collect(client.stories.iterate({ query: { per_page: 2 } }));

    expect(stories).toHaveLength(4);
    expect(requests).toHaveLength(3);
  });

  it("should read every page the API capped below per_page when it reports neither total nor per-page", async () => {
    const requests = mockList({
      path: "stories",
      key: "stories",
      itemCount: 250,
      omitTotal: true,
      omitPerPage: true,
      maxPerPage: 100,
    });
    const client = createClient();

    const stories = await collect(client.stories.iterate({ query: { per_page: 200 } }));

    expect(stories).toHaveLength(250);
    expect(requests).toHaveLength(3);
  });

  it("should start at the page given in the query", async () => {
    mockList({ path: "stories", key: "stories", itemCount: 5 });
    const client = createClient();

    const stories = await collect(client.stories.iterate({ query: { per_page: 2, page: 2 } }));

    expect(stories.map((story) => story.id)).toEqual([3, 4, 5]);
  });

  it("should yield nothing for an empty space", async () => {
    const requests = mockList({ path: "stories", key: "stories", itemCount: 0 });
    const client = createClient();

    const stories = await collect(client.stories.iterate());

    expect(stories).toEqual([]);
    expect(requests).toHaveLength(1);
  });

  it("should send the default page size when the query sets none", async () => {
    const requests = mockList({ path: "stories", key: "stories", itemCount: 3 });
    const client = createClient();

    await collect(client.stories.iterate());

    expect(requests[0]?.params.get("per_page")).toBe("25");
  });

  it("should fail with a PaginationError when a page isn't valid JSON", async () => {
    server.use(
      http.get(
        `${SPACE_URL}/stories`,
        () =>
          new HttpResponse("<html></html>", { headers: { "content-type": "application/json" } }),
      ),
    );
    const client = createClient();

    const error = await collect(client.stories.iterate()).catch((error: unknown) => error);

    expect(error).toBeInstanceOf(PaginationError);
    expect(error).toMatchObject({ reason: "invalid-response", page: 1 });
  });
});

describe("stories.pages()", () => {
  it("should yield one envelope per page with its position in the walk", async () => {
    mockList({ path: "stories", key: "stories", itemCount: 3 });
    const client = createClient();

    const pages = await collect(client.stories.pages({ query: { per_page: 2 } }));

    expect(pages.map(({ page, perPage, total }) => ({ page, perPage, total }))).toEqual([
      { page: 1, perPage: 2, total: 3 },
      { page: 2, perPage: 2, total: 3 },
    ]);
  });

  it("should end with the failed page's envelope", async () => {
    mockList({
      path: "stories",
      key: "stories",
      itemCount: 6,
      failPage: { page: 2, status: 401 },
    });
    const client = createClient();

    const pages = await collect(client.stories.pages({ query: { per_page: 2 } }));

    expect(pages).toHaveLength(2);
    expect(pages[1]?.page).toBe(2);
    expect(pages[1]?.data).toBeUndefined();
    expect(pages[1]?.error).toBeInstanceOf(PaginationError);
  });

  it("should keep walking when the caller empties a page's stories", async () => {
    mockList({ path: "stories", key: "stories", itemCount: 4 });
    const client = createClient();
    const pageNumbers: number[] = [];

    for await (const page of client.stories.pages({ query: { per_page: 2 } })) {
      pageNumbers.push(page.page);
      page.data?.stories?.splice(0);
    }

    expect(pageNumbers).toEqual([1, 2]);
  });

  it("should filter every page by the query the walk started with", async () => {
    const requests = mockList({ path: "stories", key: "stories", itemCount: 4 });
    const client = createClient();
    const options = { query: { per_page: 2, starts_with: "news/" } };

    for await (const _page of client.stories.pages(options)) {
      options.query.starts_with = "events/";
    }

    expect(requests.map(({ params }) => params.get("starts_with"))).toEqual(["news/", "news/"]);
  });

  it("should end with the failed page's envelope when a page can't be requested", async () => {
    const client = createClient({ spaceId: undefined });

    const pages = await collect(client.stories.pages());

    expect(pages).toHaveLength(1);
    expect(pages[0]).toMatchObject({ page: 1, data: undefined, response: { status: 0 } });
    expect(pages[0]?.error).toBeInstanceOf(PaginationError);
    expect(pages[0]?.error).toMatchObject({ reason: "request", page: 1 });
  });

  it("should throw a PaginationError when a page can't be requested with throwOnError", async () => {
    const client = createClient({ spaceId: undefined, throwOnError: true });

    await expect(collect(client.stories.pages())).rejects.toMatchObject({
      name: "PaginationError",
      reason: "request",
      page: 1,
    });
  });

  it("should not fetch a page before it is requested", async () => {
    const requests = mockList({ path: "stories", key: "stories", itemCount: 4 });
    const client = createClient();

    const walk = client.stories.pages({ query: { per_page: 2 } });
    await walk.next();
    await delay(20);

    expect(requests).toHaveLength(1);
    await walk.return();
  });

  it("should throw the abort reason when the caller's signal aborts with throwOnError", async () => {
    mockList({ path: "stories", key: "stories", itemCount: 4 });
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
    mockList({ path: "stories", key: "stories", itemCount: 4 });
    const client = createClient();
    const controller = new AbortController();

    const walk = client.stories.pages({ query: { per_page: 2 }, signal: controller.signal });
    const first = await walk.next();
    controller.abort();
    const pages = await collect(walk);

    expect(first.value?.error).toBeUndefined();
    expect(pages).toHaveLength(1);
    expect(pages[0]?.error).toBeInstanceOf(PaginationError);
    expect(pages[0]?.error).toMatchObject({ reason: "request", page: 2 });
  });

  it("should throw a PaginationError for a failed page with throwOnError", async () => {
    mockList({
      path: "stories",
      key: "stories",
      itemCount: 6,
      failPage: { page: 2, status: 401 },
    });
    const client = createClient({ throwOnError: true });

    await expect(collect(client.stories.pages({ query: { per_page: 2 } }))).rejects.toMatchObject({
      name: "PaginationError",
      page: 2,
    });
  });
});

describe.each([
  { resource: "assets", path: "assets", key: "assets" },
  { resource: "datasources", path: "datasources", key: "datasources" },
  { resource: "datasourceEntries", path: "datasource_entries", key: "datasource_entries" },
  { resource: "internalTags", path: "internal_tags", key: "internal_tags" },
  { resource: "sharedAssets", path: "shared_assets", key: "assets" },
  { resource: "experiments", path: "experiments", key: "experiments" },
] as const)("$resource.iterate()", ({ resource, path, key }) => {
  it("should yield each item across pages", async () => {
    mockList({ path, key, itemCount: 3 });
    const client = createClient();

    const iterable: AsyncIterable<{ id?: number | string }> = client[resource].iterate({
      query: { per_page: 2 },
    });
    const items = await collect(iterable);

    expect(items.map((item) => item.id)).toEqual([1, 2, 3]);
  });
});

describe("datasourceEntries.iterate()", () => {
  it("should page through entries of a data source given by slug", async () => {
    const entryCount = 30;
    // Filtering by slug paginates only when `per_page` is sent; otherwise every entry
    // comes back on every page, without pagination headers.
    server.use(
      http.get(`${SPACE_URL}/datasource_entries`, ({ request }) => {
        const params = new URL(request.url).searchParams;
        const entries = Array.from({ length: entryCount }, (_, index) => ({ id: index + 1 }));
        if (!params.has("per_page")) {
          return HttpResponse.json({ datasource_entries: entries });
        }
        const page = Number(params.get("page") ?? 1);
        const perPage = Number(params.get("per_page"));
        return HttpResponse.json(
          { datasource_entries: entries.slice((page - 1) * perPage, page * perPage) },
          { headers: { total: String(entryCount), "per-page": String(perPage) } },
        );
      }),
    );
    const client = createClient();

    const entries = await collect(
      client.datasourceEntries.iterate({ query: { datasource_slug: "colors" } }),
    );

    expect(entries.map((entry) => entry.id)).toEqual(
      Array.from({ length: entryCount }, (_, index) => index + 1),
    );
  });
});

describe("sharedInternalTags.iterate()", () => {
  it("should yield each shared internal tag across pages", async () => {
    mockList({ path: "shared_internal_tags", key: "internal_tags", itemCount: 3 });
    const client = createClient();

    const tags = await collect(
      client.sharedInternalTags.iterate({ query: { asset_folder_id: 1, per_page: 2 } }),
    );

    expect(tags.map((tag) => tag.id)).toEqual([1, 2, 3]);
  });

  it("should filter every page by the query the walk started with", async () => {
    const requests = mockList({ path: "shared_internal_tags", key: "internal_tags", itemCount: 4 });
    const client = createClient();
    const options = { query: { asset_folder_id: 1, per_page: 2 } };

    const walk = client.sharedInternalTags.iterate(options);
    options.query.asset_folder_id = 2;
    await collect(walk);

    expect(requests.map(({ params }) => params.get("asset_folder_id"))).toEqual(["1", "1"]);
  });
});
