import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { setupServer } from "msw/node";
import { http, HttpResponse } from "msw";
import { createManagementApiClient } from "../index";

const BASE_URL = "https://mapi.storyblok.com/v1/disclaimers";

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

describe("disclaimers.create()", () => {
  it("should send the disclaimer to accept and return the acceptance", async () => {
    let requestBody: unknown;
    const disclaimer = { id: 3, key: "lab-terms", name: "Lab terms", url: null, accepted: true };
    server.use(
      http.post(BASE_URL, async ({ request }) => {
        requestBody = await request.json();
        return HttpResponse.json(disclaimer);
      }),
    );
    const body = { space_id: 123, disclaimer: "lab-terms" };

    const result = await createClient().disclaimers.create({ body });

    expect(requestBody).toEqual(body);
    expect(result.data).toEqual(disclaimer);
  });

  it("should return the validation error on 422", async () => {
    server.use(
      http.post(BASE_URL, () => HttpResponse.json({ disclaimer: ["is unknown"] }, { status: 422 })),
    );

    const result = await createClient().disclaimers.create({
      body: { space_id: 123, disclaimer: "unknown" },
    });

    expect(result.error?.response.status).toBe(422);
  });
});
