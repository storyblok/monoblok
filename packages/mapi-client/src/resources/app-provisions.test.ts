import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { setupServer } from "msw/node";
import { http, HttpResponse } from "msw";
import { createManagementApiClient } from "../index";

const BASE_URL = "https://mapi.storyblok.com/v1/spaces/:space_id/app_provisions";
const APP_PROVISION = {
  app_id: 42,
  slug: "my-plugin",
  name: "My plugin",
  public_config: null,
  session: null,
  plan_level: null,
  in_sidebar: true,
  in_toolbar: false,
  sidebar_icon: null,
  enable_space_settings: true,
  space_level_settings: null,
};

const server = setupServer();

beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const createClient = (spaceId?: number) =>
  createManagementApiClient({
    personalAccessToken: "test-token",
    spaceId,
    region: "eu",
    rateLimit: false,
  });

describe("appProvisions.list()", () => {
  it("should list the apps installed in the space", async () => {
    let requestedSpaceId: string | undefined;
    server.use(
      http.get(BASE_URL, ({ params }) => {
        requestedSpaceId = String(params.space_id);
        return HttpResponse.json({ app_provisions: [APP_PROVISION] });
      }),
    );

    const result = await createClient(123).appProvisions.list();

    expect(requestedSpaceId).toBe("123");
    expect(result.data?.app_provisions).toEqual([APP_PROVISION]);
  });

  it("should use the space id from the path option over the client default", async () => {
    let requestedSpaceId: string | undefined;
    server.use(
      http.get(BASE_URL, ({ params }) => {
        requestedSpaceId = String(params.space_id);
        return HttpResponse.json({ app_provisions: [] });
      }),
    );

    await createClient(123).appProvisions.list({ path: { space_id: 999 } });

    expect(requestedSpaceId).toBe("999");
  });

  it("should throw when no space id is available", () => {
    expect(() => createClient().appProvisions.list()).toThrow(/Missing space_id/);
  });

  it("should return the error on 401", async () => {
    server.use(
      http.get(BASE_URL, () => HttpResponse.json({ error: "Unauthorized" }, { status: 401 })),
    );

    const result = await createClient(123).appProvisions.list();

    expect(result.data).toBeUndefined();
    expect(result.error?.response.status).toBe(401);
  });
});

describe("appProvisions.get()", () => {
  it("should retrieve the provision of an app by the app id", async () => {
    let requestedId: string | undefined;
    const app = { id: 42, slug: "my-plugin", name: "My plugin" };
    server.use(
      http.get(`${BASE_URL}/:id`, ({ params }) => {
        requestedId = String(params.id);
        return HttpResponse.json({ app_provision: APP_PROVISION, app, granted: true });
      }),
    );

    const result = await createClient(123).appProvisions.get(42);

    expect(requestedId).toBe("42");
    expect(result.data).toEqual({ app_provision: APP_PROVISION, app, granted: true });
  });

  it("should return the error on 404", async () => {
    server.use(
      http.get(`${BASE_URL}/:id`, () => HttpResponse.json({ error: "Not found" }, { status: 404 })),
    );

    const result = await createClient(123).appProvisions.get(42);

    expect(result.error?.response.status).toBe(404);
  });
});

describe("appProvisions.install()", () => {
  it("should send the app id and return the created provision", async () => {
    let requestedSpaceId: string | undefined;
    let requestBody: unknown;
    server.use(
      http.post(BASE_URL, async ({ params, request }) => {
        requestedSpaceId = String(params.space_id);
        requestBody = await request.json();
        return HttpResponse.json({ app_provision: APP_PROVISION }, { status: 201 });
      }),
    );
    const body = { app_provision: { app_id: 42 } };

    const result = await createClient(123).appProvisions.install({ body });

    expect(requestedSpaceId).toBe("123");
    expect(requestBody).toEqual(body);
    expect(result.data?.app_provision).toEqual(APP_PROVISION);
  });
});

describe("appProvisions.update()", () => {
  it("should send the settings for the provision of the app", async () => {
    let requestedId: string | undefined;
    let requestBody: unknown;
    const space_level_settings = { theme: "dark" };
    server.use(
      http.patch(`${BASE_URL}/:id`, async ({ params, request }) => {
        requestedId = String(params.id);
        requestBody = await request.json();
        return HttpResponse.json({
          app_provision: { ...APP_PROVISION, space_level_settings },
        });
      }),
    );
    const body = { app_provision: { space_level_settings } };

    const result = await createClient(123).appProvisions.update(42, { body });

    expect(requestedId).toBe("42");
    expect(requestBody).toEqual(body);
    expect(result.data?.app_provision.space_level_settings).toEqual(space_level_settings);
  });
});

describe("appProvisions.uninstall()", () => {
  it("should delete the provision of the app", async () => {
    let requestedId: string | undefined;
    server.use(
      http.delete(`${BASE_URL}/:id`, ({ params }) => {
        requestedId = String(params.id);
        return new HttpResponse(null, { status: 204 });
      }),
    );

    const result = await createClient(123).appProvisions.uninstall(42);

    expect(requestedId).toBe("42");
    expect(result.error).toBeUndefined();
    expect(result.response.status).toBe(204);
  });
});
