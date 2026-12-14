import { describe, expect, it } from "vitest";
import { renderResource } from "./resources.ts";

const SPEC = {
  paths: {
    "/v1/spaces/{space_id}/webhook_endpoints/{id}": {
      get: { operationId: "getWebhookEndpoint", responses: { "200": {}, "401": {} } },
    },
    "/v1/spaces/{space_id}/webhook_endpoints/{id}/test": {
      post: { operationId: "testWebhookEndpoint", responses: { "401": {} } },
    },
  },
};

describe("renderResource", () => {
  it("should fail when a method maps to an operation the spec doesn't have", () => {
    expect(() =>
      renderResource(SPEC, "mapi", {
        name: "webhooks",
        idArgument: "webhookId",
        methods: { get: "getWebhook" },
      }),
    ).toThrow('Resource "webhooks" maps `get` to unknown operation "getWebhook".');
  });

  it("should fail when an operation has an {id} path parameter but the resource names no argument for it", () => {
    expect(() =>
      renderResource(SPEC, "mapi", { name: "webhooks", methods: { get: "getWebhookEndpoint" } }),
    ).toThrow('Resource "webhooks" needs an `idArgument` for its {id} path parameter.');
  });

  it("should fail when an operation declares no success response", () => {
    expect(() =>
      renderResource(SPEC, "mapi", {
        name: "webhooks",
        idArgument: "webhookId",
        methods: { test: "testWebhookEndpoint" },
      }),
    ).toThrow('Operation "testWebhookEndpoint" declares no success response.');
  });
});
