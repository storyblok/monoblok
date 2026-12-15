import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { setupServer } from "msw/node";
import { http, HttpResponse } from "msw";
import { createManagementApiClient } from "../index";

const BASE_URL = "https://mapi.storyblok.com/v1/field_types";
const FIELD_TYPE_SUMMARY = { id: 9, name: "my-field-plugin", approved_version: null };
const FIELD_TYPE = {
  ...FIELD_TYPE_SUMMARY,
  body: "source",
  compiled_body: "compiled",
  space_ids: [123],
  options: null,
  last_versions: [],
  belongs_to_partner: false,
  belongs_to_org: false,
  user: null,
};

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

describe("fieldTypes.list()", () => {
  it("should list the field types without a space id", async () => {
    server.use(http.get(BASE_URL, () => HttpResponse.json({ field_types: [FIELD_TYPE_SUMMARY] })));

    const result = await createClient().fieldTypes.list();

    expect(result.data?.field_types).toEqual([FIELD_TYPE_SUMMARY]);
  });

  it("should forward the query", async () => {
    let searchParams: URLSearchParams | undefined;
    server.use(
      http.get(BASE_URL, ({ request }) => {
        searchParams = new URL(request.url).searchParams;
        return HttpResponse.json({ field_types: [] });
      }),
    );

    await createClient().fieldTypes.list({ query: { search: "my-field", only_mine: 1 } });

    expect(searchParams?.get("search")).toBe("my-field");
    expect(searchParams?.get("only_mine")).toBe("1");
  });

  it("should return the error on 401", async () => {
    server.use(
      http.get(BASE_URL, () => HttpResponse.json({ error: "Unauthorized" }, { status: 401 })),
    );

    const result = await createClient().fieldTypes.list();

    expect(result.data).toBeUndefined();
    expect(result.error?.response.status).toBe(401);
  });
});

describe("fieldTypes.get()", () => {
  it("should retrieve a single field type", async () => {
    let requestedId: string | undefined;
    server.use(
      http.get(`${BASE_URL}/:id`, ({ params }) => {
        requestedId = String(params.id);
        return HttpResponse.json({ field_type: FIELD_TYPE });
      }),
    );

    const result = await createClient().fieldTypes.get(9);

    expect(requestedId).toBe("9");
    expect(result.data?.field_type).toEqual(FIELD_TYPE);
  });

  it("should retrieve a single field type by name", async () => {
    let requestedId: string | undefined;
    server.use(
      http.get(`${BASE_URL}/:id`, ({ params }) => {
        requestedId = String(params.id);
        return HttpResponse.json({ field_type: FIELD_TYPE });
      }),
    );

    await createClient().fieldTypes.get("my-field");

    expect(requestedId).toBe("my-field");
  });
});

describe("fieldTypes.update()", () => {
  it("should send the update with its query", async () => {
    let requestedId: string | undefined;
    let requestBody: unknown;
    let publish: string | null = null;
    server.use(
      http.put(`${BASE_URL}/:id`, async ({ params, request }) => {
        requestedId = String(params.id);
        requestBody = await request.json();
        publish = new URL(request.url).searchParams.get("publish");
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const body = { field_type: { compiled_body: "compiled", space_ids: [123, 456] } };

    const result = await createClient().fieldTypes.update(9, { body, query: { publish: true } });

    expect(requestedId).toBe("9");
    expect(requestBody).toEqual(body);
    expect(publish).toBe("true");
    expect(result.error).toBeUndefined();
    expect(result.response.status).toBe(204);
  });

  it("should return the validation error on 422", async () => {
    server.use(
      http.put(`${BASE_URL}/:id`, () =>
        HttpResponse.json({ body: ["is invalid"] }, { status: 422 }),
      ),
    );

    const result = await createClient().fieldTypes.update(9, {
      body: { field_type: { body: "" } },
    });

    expect(result.error?.response.status).toBe(422);
  });
});
