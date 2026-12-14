import { describe, expect, it } from "vitest";
import { applyInputPatches, applySpecPatches } from "./patches.ts";

const webhookSpec = () => ({
  paths: {
    "/v1/spaces/{space_id}/webhook_endpoints": {
      post: {
        requestBody: {
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/WebhookEndpointRequest" } },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      WebhookEndpointRequest: {
        type: "object",
        properties: {
          webhook_endpoint: {
            type: "object",
            properties: {
              name: { type: "string" },
              description: { type: "string" },
              secret: { type: "string" },
            },
          },
        },
      },
    },
  },
});

type Property = { type: string | string[] };
type Patched = {
  components: {
    schemas: Record<
      string,
      { properties: { webhook_endpoint: { properties: Record<string, Property> } } }
    >;
  };
};

/** Reads the patched spec back in the shape the assertions walk. */
function webhookRequestProperties(spec: unknown, schema: string): Record<string, Property> {
  const patched: Patched = JSON.parse(JSON.stringify(spec));
  return patched.components.schemas[schema].properties.webhook_endpoint.properties;
}

describe("applyInputPatches", () => {
  it("should let webhook requests clear the description and the secret", () => {
    const spec = webhookSpec();

    applyInputPatches("mapi", spec);

    for (const schema of ["WebhookEndpointRequest", "CreateWebhookEndpointRequest"]) {
      const properties = webhookRequestProperties(spec, schema);
      expect(properties.description.type).toEqual(["string", "null"]);
      expect(properties.secret.type).toEqual(["string", "null"]);
      expect(properties.name.type).toBe("string");
    }
  });
});

describe("applySpecPatches", () => {
  it("should apply the per-schema patches the type generator applies", () => {
    const spec = {
      paths: {},
      components: {
        schemas: {
          ComponentUpdateRequest: {
            type: "object",
            properties: {
              component: { type: "object", properties: { description: { type: "string" } } },
            },
          },
        },
      },
    };

    applySpecPatches("mapi", spec);

    expect(
      spec.components.schemas.ComponentUpdateRequest.properties.component.properties.description
        .type,
    ).toEqual(["string", "null"]);
  });
});

const TOKEN_PARAM = { name: "token", in: "query", required: true, schema: { type: "string" } };
const PAGE_PARAM = { name: "page", in: "query", schema: { type: "integer" } };

describe("CAPI input patch", () => {
  it("should drop the token query parameter that the security scheme already covers", () => {
    const spec = {
      paths: {
        "/v2/cdn/datasources": {
          parameters: [TOKEN_PARAM],
          get: { parameters: [TOKEN_PARAM, PAGE_PARAM] },
        },
      },
    };

    applyInputPatches("capi", spec);

    expect(spec.paths["/v2/cdn/datasources"].parameters).toEqual([]);
    expect(spec.paths["/v2/cdn/datasources"].get.parameters).toEqual([PAGE_PARAM]);
  });

  it("should keep a token parameter that is not a query parameter", () => {
    const headerToken = { ...TOKEN_PARAM, in: "header" };
    const spec = { paths: { "/v2/cdn/links": { get: { parameters: [headerToken] } } } };

    applyInputPatches("capi", spec);

    expect(spec.paths["/v2/cdn/links"].get.parameters).toEqual([headerToken]);
  });

  it("should declare with_taxonomy_terms on the story endpoints", () => {
    const spec = {
      paths: {
        "/v2/cdn/stories": { get: { parameters: [PAGE_PARAM] } },
        "/v2/cdn/stories/{id}": { get: { parameters: [] } },
      },
    };

    applyInputPatches("capi", spec);

    for (const path of ["/v2/cdn/stories", "/v2/cdn/stories/{id}"] as const) {
      expect(spec.paths[path].get.parameters).toContainEqual(
        expect.objectContaining({ name: "with_taxonomy_terms", in: "query" }),
      );
    }
  });

  it("should keep an upstream with_taxonomy_terms parameter", () => {
    const upstreamParam = { name: "with_taxonomy_terms", in: "query", schema: { type: "string" } };
    const spec = { paths: { "/v2/cdn/stories": { get: { parameters: [upstreamParam] } } } };

    applyInputPatches("capi", spec);

    expect(spec.paths["/v2/cdn/stories"].get.parameters).toEqual([upstreamParam]);
  });
});

describe("MAPI input patch", () => {
  it("should add a create schema for webhooks that requires the fields the API requires", () => {
    const spec = {
      paths: {
        "/v1/spaces/{space_id}/webhook_endpoints": {
          post: {
            requestBody: {
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/WebhookEndpointRequest" },
                },
              },
            },
          },
        },
      },
      components: {
        schemas: {
          WebhookEndpointRequest: {
            type: "object",
            properties: { webhook_endpoint: { type: "object", properties: {} } },
          },
        },
      },
    };

    applyInputPatches("mapi", spec);

    expect(spec.components.schemas).toHaveProperty(
      "CreateWebhookEndpointRequest.properties.webhook_endpoint.required",
      ["name", "endpoint", "actions"],
    );
  });
});

describe("MAPI Strata search patch", () => {
  const STRATA_PATH = "/v1/spaces/{space_id}/strata/search";

  it("should declare the search operation and its schemas when the spec has neither", () => {
    const spec = { paths: {}, components: { schemas: {} } };

    applyInputPatches("mapi", spec);

    expect(spec.paths).toHaveProperty([STRATA_PATH, "get", "operationId"], "searchStrataIndex");
    expect(Object.keys(spec.components.schemas)).toEqual(
      expect.arrayContaining(["StrataSearchHit", "StrataSearchResults", "StrataErrorResponse"]),
    );
  });

  it("should keep the schemas the spec already declares", () => {
    const upstreamHit = { type: "object", properties: { excerpt: { type: "string" } } };
    const spec = { paths: {}, components: { schemas: { StrataSearchHit: upstreamHit } } };

    applyInputPatches("mapi", spec);

    expect(spec.components.schemas.StrataSearchHit).toBe(upstreamHit);
  });

  it("should leave an upstream search operation alone", () => {
    const upstreamPath = { get: { operationId: "searchStrata" } };
    const spec = { paths: { [STRATA_PATH]: upstreamPath }, components: { schemas: {} } };

    applyInputPatches("mapi", spec);

    expect(spec.paths[STRATA_PATH]).toBe(upstreamPath);
    expect(spec.components.schemas).toEqual({});
  });
});
