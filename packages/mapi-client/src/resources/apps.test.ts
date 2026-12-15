import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { setupServer } from "msw/node";
import { http, HttpResponse } from "msw";
import { createManagementApiClient } from "../index";

const BASE_URL = "https://mapi.storyblok.com/v1/apps";
const APP = { id: 42, slug: "my-plugin", name: "My plugin" };

const server = setupServer();

beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const createClient = () =>
  createManagementApiClient({
    personalAccessToken: "test-token",
    region: "eu",
    rateLimit: false,
  });

describe("apps.list()", () => {
  it("should list the apps without a space id", async () => {
    server.use(http.get(BASE_URL, () => HttpResponse.json({ apps: [APP] })));

    const result = await createClient().apps.list();

    expect(result.data?.apps).toEqual([APP]);
  });

  it("should forward the query", async () => {
    let searchParams: URLSearchParams | undefined;
    server.use(
      http.get(BASE_URL, ({ request }) => {
        searchParams = new URL(request.url).searchParams;
        return HttpResponse.json({ apps: [] });
      }),
    );

    await createClient().apps.list({ query: { search: "plugin", space_id: 123, page: 2 } });

    expect(searchParams?.get("search")).toBe("plugin");
    expect(searchParams?.get("space_id")).toBe("123");
    expect(searchParams?.get("page")).toBe("2");
  });

  it("should return the error on 401", async () => {
    server.use(
      http.get(BASE_URL, () => HttpResponse.json({ error: "Unauthorized" }, { status: 401 })),
    );

    const result = await createClient().apps.list();

    expect(result.data).toBeUndefined();
    expect(result.error?.response.status).toBe(401);
  });
});

describe("apps.get()", () => {
  it.each([42, "my-plugin"])("should retrieve an app by %j", async (idOrSlug) => {
    let requestedId: string | undefined;
    server.use(
      http.get(`${BASE_URL}/:id`, ({ params }) => {
        requestedId = String(params.id);
        return HttpResponse.json({ app: APP });
      }),
    );

    const result = await createClient().apps.get(idOrSlug);

    expect(requestedId).toBe(String(idOrSlug));
    expect(result.data?.app).toEqual(APP);
  });

  it("should forward the space id query", async () => {
    let spaceId: string | null = null;
    server.use(
      http.get(`${BASE_URL}/:id`, ({ request }) => {
        spaceId = new URL(request.url).searchParams.get("space_id");
        return HttpResponse.json({ app: APP });
      }),
    );

    await createClient().apps.get(42, { query: { space_id: 123 } });

    expect(spaceId).toBe("123");
  });
});
