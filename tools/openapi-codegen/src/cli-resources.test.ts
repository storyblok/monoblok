import { describe, expect, it } from "vitest";
import { buildCliResources, CLI_RESOURCES_KEY } from "./cli-resources.ts";

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const jsonContent = (schema: unknown) => ({ content: { "application/json": { schema } } });
const enveloped = <S>(key: string, schema: S) => ({
  type: "object",
  properties: { [key]: schema } as Record<string, S>,
});

const webhookRequest = (required?: string[]) =>
  enveloped("webhook_endpoint", {
    type: "object",
    ...(required ? { required } : {}),
    properties: {
      name: { type: "string" },
      endpoint: { type: "string" },
      secret: { type: "string" },
      actions: { type: "array", items: { type: "string" } },
    },
  });

const definition = {
  noun: { singular: "webhook", plural: "webhooks" },
  client: "webhooks",
  envelope: "webhook_endpoint",
  listKey: "webhook_endpoints",
  nameField: "name",
  operations: {
    list: "listWebhookEndpoints",
    get: "getWebhookEndpoint",
    create: "createWebhookEndpoint",
    update: "updateWebhookEndpoint",
    delete: "deleteWebhookEndpoint",
  },
  allowedValues: {
    actions: {
      operationId: "listWebhookAllowedActions",
      method: "allowedActions",
      listKey: "allowed_actions",
      valueField: "action",
    },
  },
};

function overlaidSpec() {
  return {
    paths: {
      "/webhook_endpoints": {
        get: {
          operationId: "listWebhookEndpoints",
          responses: {
            "200": jsonContent(
              enveloped("webhook_endpoints", { type: "array", items: ref("WebhookEndpoint") }),
            ),
          },
        },
        post: {
          operationId: "createWebhookEndpoint",
          requestBody: jsonContent(ref("CreateWebhookEndpointRequest")),
          responses: { "201": jsonContent(enveloped("webhook_endpoint", ref("WebhookEndpoint"))) },
        },
      },
      "/webhook_endpoints/allowed_actions": {
        get: {
          operationId: "listWebhookAllowedActions",
          responses: {
            "200": jsonContent(
              enveloped("allowed_actions", {
                type: "array",
                items: { type: "object", properties: { action: { type: "string" } } },
              }),
            ),
          },
        },
      },
      "/webhook_endpoints/{id}": {
        get: {
          operationId: "getWebhookEndpoint",
          responses: { "200": jsonContent(enveloped("webhook_endpoint", ref("WebhookEndpoint"))) },
        },
        patch: {
          operationId: "updateWebhookEndpoint",
          requestBody: jsonContent(ref("WebhookEndpointRequest")),
        },
        delete: { operationId: "deleteWebhookEndpoint" },
      },
    },
    components: {
      schemas: {
        WebhookEndpoint: {
          type: "object",
          properties: {
            id: { type: "integer" },
            name: { type: "string" },
            endpoint: { type: "string" },
            secret: { type: ["string", "null"], format: "password" },
            actions: { type: "array", items: { type: "string" } },
          },
        },
        WebhookEndpointRequest: webhookRequest(),
        CreateWebhookEndpointRequest: webhookRequest(["name", "endpoint", "actions"]),
      },
    },
    [CLI_RESOURCES_KEY]: { webhook: structuredClone(definition) },
  };
}

describe("buildCliResources", () => {
  it("should read a resource's fields, secrets and client types from the spec", () => {
    const [webhook] = buildCliResources(overlaidSpec());

    expect(webhook.id).toBe("webhook");
    expect(webhook.fields.writable.actions).toEqual({
      type: "string[]",
      required: true,
      nullable: false,
    });
    expect(webhook.secretFields).toEqual(["secret"]);
    expect(webhook.types).toEqual({
      record: "Webhook",
      create: "WebhookCreate",
      update: "WebhookUpdate",
    });
  });

  it("should fail when the overlay isn't applied", () => {
    const spec: Record<string, unknown> = overlaidSpec();
    delete spec[CLI_RESOURCES_KEY];

    expect(() => buildCliResources(spec)).toThrow(/no x-cli-resources map/);
  });

  it("should fail on a definition key it doesn't know, naming it", () => {
    const spec = overlaidSpec();
    Object.assign(spec[CLI_RESOURCES_KEY].webhook, { nameFeild: "name" });

    expect(() => buildCliResources(spec)).toThrow(
      /x-cli-resources\.webhook: unknown keys: nameFeild/,
    );
  });

  it("should fail on a verb without an operation", () => {
    const spec = overlaidSpec();
    const operations: Partial<typeof definition.operations> =
      spec[CLI_RESOURCES_KEY].webhook.operations;
    delete operations.delete;

    expect(() => buildCliResources(spec)).toThrow(/webhook\.operations\.delete/);
  });

  it("should fail on an operation the spec doesn't declare", () => {
    const spec = overlaidSpec();
    spec[CLI_RESOURCES_KEY].webhook.operations.delete = "removeWebhookEndpoint";

    expect(() => buildCliResources(spec)).toThrow(/removeWebhookEndpoint/);
  });

  it("should fail on a list that pages, since generated resources list in one request", () => {
    const spec = overlaidSpec();
    Object.assign(spec.paths["/webhook_endpoints"].get, {
      parameters: [{ name: "page", in: "query", schema: { type: "integer" } }],
    });

    expect(() => buildCliResources(spec)).toThrow(/pages/);
  });

  it("should fail on a list key that doesn't hold the records", () => {
    const spec = overlaidSpec();
    spec[CLI_RESOURCES_KEY].webhook.listKey = "webhooks";

    expect(() => buildCliResources(spec)).toThrow(/"webhooks" in the response/);
  });

  it("should fail on a name field that isn't a writable string", () => {
    const spec = overlaidSpec();
    spec[CLI_RESOURCES_KEY].webhook.nameField = "actions";

    expect(() => buildCliResources(spec)).toThrow(/webhook\.nameField/);
  });

  it("should fail on allowed values for a field that isn't a string or a string list", () => {
    const spec = overlaidSpec();
    const { allowedValues } = spec[CLI_RESOURCES_KEY].webhook;
    Object.assign(allowedValues, { id: allowedValues.actions });

    expect(() => buildCliResources(spec)).toThrow(/webhook\.allowedValues\.id/);
  });

  it("should fail on a json field, which has no guard to check it", () => {
    const spec = overlaidSpec();
    for (const name of ["WebhookEndpointRequest", "CreateWebhookEndpointRequest"] as const) {
      const body = spec.components.schemas[name].properties.webhook_endpoint;
      Object.assign(body.properties, { headers: { type: "object" } });
    }

    expect(() => buildCliResources(spec)).toThrow(/json fields yet: headers/);
  });

  it("should fail on a request schema the mapi-client exports no type for", () => {
    const spec = overlaidSpec();
    Object.assign(spec.components.schemas, { PatchWebhookEndpointRequest: webhookRequest() });
    spec.paths["/webhook_endpoints/{id}"].patch.requestBody = jsonContent(
      ref("PatchWebhookEndpointRequest"),
    );

    expect(() => buildCliResources(spec)).toThrow(
      /No mapi alias for "PatchWebhookEndpointRequest"/,
    );
  });
});
