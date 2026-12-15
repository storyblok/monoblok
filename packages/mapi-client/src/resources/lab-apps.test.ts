import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { setupServer } from "msw/node";
import { http, HttpResponse } from "msw";
import { createManagementApiClient } from "../index";

const BASE_URL = "https://mapi.storyblok.com/v1/spaces/:space_id/lab_apps";
const LAB_APP = { id: 5, name: "Lab plugin", slug: "lab-plugin", terms: [] };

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

describe("labApps.list()", () => {
  it("should list the lab apps of the space", async () => {
    let requestedSpaceId: string | undefined;
    server.use(
      http.get(BASE_URL, ({ params }) => {
        requestedSpaceId = String(params.space_id);
        return HttpResponse.json({ allowed_apps: [LAB_APP] });
      }),
    );

    const result = await createClient(123).labApps.list();

    expect(requestedSpaceId).toBe("123");
    expect(result.data?.allowed_apps).toEqual([LAB_APP]);
  });

  it("should use the space id from the path option over the client default", async () => {
    let requestedSpaceId: string | undefined;
    server.use(
      http.get(BASE_URL, ({ params }) => {
        requestedSpaceId = String(params.space_id);
        return HttpResponse.json({ allowed_apps: [] });
      }),
    );

    await createClient(123).labApps.list({ path: { space_id: 999 } });

    expect(requestedSpaceId).toBe("999");
  });

  it("should throw when no space id is available", () => {
    expect(() => createClient().labApps.list()).toThrow(/Missing space_id/);
  });
});
