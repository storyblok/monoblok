import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { setupServer } from "msw/node";
import { http, HttpResponse } from "msw";
import { createApiClient } from "../index";
import { redirectToCurrentCv } from "../../test/origin";

const server = setupServer();

beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe("datasourceEntries.list()", () => {
  it("should successfully retrieve datasource entries", async () => {
    server.use(
      http.get("https://api.storyblok.com/v2/cdn/datasource_entries", () => {
        return HttpResponse.json({
          datasource_entries: [],
          cv: 12345,
        });
      }),
    );
    const client = createApiClient({
      accessToken: "test-token",
    });

    const result = await client.datasourceEntries.list();

    expect(result.error).toBeUndefined();
    expect(Array.isArray(result.data?.datasource_entries)).toBe(true);
  });

  it("should pass query parameters when filtering by datasource", async () => {
    server.use(
      http.get(
        "https://api.storyblok.com/v2/cdn/datasource_entries",
        ({ request }: { request: Request }) => {
          const url = new URL(request.url);
          return HttpResponse.json({
            datasource_entries: [
              {
                id: 1,
                name: "entry-one",
                value: "value-one",
              },
            ],
            cv: 12345,
            _datasource: url.searchParams.get("datasource"),
          });
        },
      ),
    );
    const client = createApiClient({
      accessToken: "test-token",
    });

    const result = await client.datasourceEntries.list({ query: { datasource: "my-datasource" } });

    expect(result.error).toBeUndefined();
    expect(Array.isArray(result.data?.datasource_entries)).toBe(true);
    expect(result.data?.datasource_entries).toHaveLength(1);
    expect(result.data?.datasource_entries[0]?.name).toBe("entry-one");
  });

  it("should return error response on 401", async () => {
    server.use(
      http.get("https://api.storyblok.com/v2/cdn/datasource_entries", () => {
        return HttpResponse.json(
          {
            error: "Unauthorized",
            message: "Access token is invalid",
          },
          { status: 401 },
        );
      }),
    );
    const client = createApiClient({
      accessToken: "invalid-token",
    });

    const result = await client.datasourceEntries.list();

    expect(result.error).toBeDefined();
    expect(result.data).toBeUndefined();
    expect(result.response.status).toBe(401);
  });
});

describe("datasourceEntries.list() and the content version", () => {
  it("should learn the cv a datasource entries request was redirected to", async () => {
    const storyCvs: (string | null)[] = [];
    server.use(
      // Spaces created since May 2025 redirect datasource entries like stories.
      http.get(
        "https://api.storyblok.com/v2/cdn/datasource_entries",
        ({ request }) =>
          redirectToCurrentCv(request, 2000) ??
          HttpResponse.json({ datasource_entries: [], cv: 2000 }),
      ),
      http.get("https://api.storyblok.com/v2/cdn/stories/:slug", ({ request }) => {
        storyCvs.push(new URL(request.url).searchParams.get("cv"));
        return HttpResponse.json({ story: { id: 1, content: {} }, cv: 2000 });
      }),
    );
    const client = createApiClient({ accessToken: "datasource-entries-redirected" });

    await client.datasourceEntries.list();
    await client.stories.get("home");

    expect(storyCvs).toEqual(["2000"]);
  });
});
