import { createRequire } from "node:module";
import { afterAll, beforeAll, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";

// CommonJS consumers load the ESM build through Node's require(esm).
// Runs post-build (nx task graph ensures build → test order).

const server = setupServer(
  http.get("https://api.storyblok.com/v2/cdn/stories", () => HttpResponse.json({ stories: [] })),
);

beforeAll(() => server.listen());
afterAll(() => server.close());

const req = createRequire(import.meta.url);

it("should perform requests when loaded with require()", async () => {
  const { createApiClient } = req("@storyblok/api-client");
  const client = createApiClient({
    accessToken: "x",
  });

  const { data, error } = await client.stories.list({ query: { version: "draft" } });

  expect(error).toBeUndefined();
  expect(data).toEqual({ stories: [] });
});
