import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { createManagementApiClient } from "./index";
import type { RateLimitContext, RateLimiter } from "./utils/limiter";
import { ClientError } from "./error";
import type { RateLimitConfig } from "./utils/rate-limit";

const server = setupServer();

beforeAll(() => server.listen());
afterEach(() => {
  server.resetHandlers();
  vi.useRealTimers();
});
afterAll(() => server.close());

describe("createManagementApiClient - region base URLs", () => {
  it.each([
    { region: "eu" as const, expectedHost: "mapi.storyblok.com" },
    { region: "us" as const, expectedHost: "api-us.storyblok.com" },
    { region: "ap" as const, expectedHost: "api-ap.storyblok.com" },
    { region: "ca" as const, expectedHost: "api-ca.storyblok.com" },
    { region: "cn" as const, expectedHost: "app.storyblokchina.cn" },
  ])("should use $expectedHost for region=$region", async ({ region, expectedHost }) => {
    let capturedUrl = "";
    server.use(
      http.get(`https://${expectedHost}/v1/spaces`, ({ request }) => {
        capturedUrl = request.url;
        return HttpResponse.json({ spaces: [] });
      }),
    );

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region,
      rateLimit: false,
    });

    await client.spaces.list();

    expect(capturedUrl).toContain(expectedHost);
  });

  it("should use custom baseUrl when provided, ignoring region", async () => {
    let capturedUrl = "";
    server.use(
      http.get("https://custom.example.com/v1/spaces", ({ request }) => {
        capturedUrl = request.url;
        return HttpResponse.json({ spaces: [] });
      }),
    );

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      baseUrl: "https://custom.example.com",
      rateLimit: false,
    });

    await client.spaces.list();

    expect(capturedUrl).toContain("custom.example.com");
  });
});

describe("createManagementApiClient - region from spaceId", () => {
  const US_SPACE_ID = 564469716905585;
  const LEGACY_AP_SPACE_ID = 3_500_000;
  const SPACE_ID_WITHOUT_REGION = 5_000_000;

  const captureHost = (host: string) => {
    const captured = { url: "" };
    server.use(
      http.get(`https://${host}/v1/spaces`, ({ request }) => {
        captured.url = request.url;
        return HttpResponse.json({ spaces: [] });
      }),
    );
    return captured;
  };

  it.each([
    { spaceId: US_SPACE_ID, expectedHost: "api-us.storyblok.com" },
    { spaceId: LEGACY_AP_SPACE_ID, expectedHost: "api-ap.storyblok.com" },
  ])(
    "should send requests for space $spaceId to $expectedHost when no region is given",
    async ({ spaceId, expectedHost }) => {
      const captured = captureHost(expectedHost);
      const client = createManagementApiClient({
        personalAccessToken: "test-token",
        spaceId,
        rateLimit: false,
      });

      await client.spaces.list();

      expect(captured.url).toContain(expectedHost);
    },
  );

  it("should prefer an explicit region over the one the spaceId encodes", async () => {
    const captured = captureHost("mapi.storyblok.com");
    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: US_SPACE_ID,
      region: "eu",
      rateLimit: false,
    });

    await client.spaces.list();

    expect(captured.url).toContain("mapi.storyblok.com");
  });

  it("should prefer an explicit baseUrl over the region the spaceId encodes", async () => {
    const captured = captureHost("custom.example.com");
    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: US_SPACE_ID,
      baseUrl: "https://custom.example.com",
      rateLimit: false,
    });

    await client.spaces.list();

    expect(captured.url).toContain("custom.example.com");
  });

  it.each([
    { description: "no spaceId", spaceId: undefined },
    { description: "a spaceId that encodes no region", spaceId: SPACE_ID_WITHOUT_REGION },
  ])("should fall back to the EU host for $description", async ({ spaceId }) => {
    const captured = captureHost("mapi.storyblok.com");
    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId,
      rateLimit: false,
    });

    await client.spaces.list();

    expect(captured.url).toContain("mapi.storyblok.com");
  });
});

describe("createManagementApiClient - HTTP requests", () => {
  it("should retrieve spaces successfully", async () => {
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces", () =>
        HttpResponse.json({ spaces: [{ id: 1, name: "Test Space" }] }),
      ),
    );

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });

    const result = await client.spaces.list();

    expect(result.error).toBeUndefined();
    expect(result.data?.spaces).toHaveLength(1);
  });

  it("should retry 429 responses and eventually succeed", async () => {
    vi.useFakeTimers();

    let requestCount = 0;
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces", () => {
        requestCount++;
        if (requestCount <= 2) {
          return new HttpResponse(null, {
            status: 429,
            headers: { "retry-after": "1" },
          });
        }
        return HttpResponse.json({ spaces: [] });
      }),
    );

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
      retry: { limit: 5, methods: ["get"], statusCodes: [429] },
    });

    const promise = client.spaces.list();
    await vi.advanceTimersByTimeAsync(5000);
    const result = await promise;

    expect(requestCount).toBeGreaterThanOrEqual(3);
    expect(result.data?.spaces).toBeDefined();
  });

  it("should send Authorization header for personalAccessToken", async () => {
    let capturedAuth = "";
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces", ({ request }) => {
        capturedAuth = request.headers.get("authorization") ?? "";
        return HttpResponse.json({ spaces: [] });
      }),
    );

    const client = createManagementApiClient({
      personalAccessToken: "my-access-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });

    await client.spaces.list();

    expect(capturedAuth).toBe("my-access-token");
  });

  it("should send Bearer Authorization header for oauthToken", async () => {
    let capturedAuth = "";
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces", ({ request }) => {
        capturedAuth = request.headers.get("authorization") ?? "";
        return HttpResponse.json({ spaces: [] });
      }),
    );

    const client = createManagementApiClient({
      oauthToken: "my-oauth-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });

    await client.spaces.list();

    expect(capturedAuth).toBe("Bearer my-oauth-token");
  });

  it("should resolve a function oauthToken before every request", async () => {
    const capturedAuth: string[] = [];
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces", ({ request }) => {
        capturedAuth.push(request.headers.get("authorization") ?? "");
        return HttpResponse.json({ spaces: [] });
      }),
    );

    let token = "first-token";
    const client = createManagementApiClient({
      oauthToken: () => token,
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });

    await client.spaces.list();
    token = "second-token";
    await client.spaces.list();

    expect(capturedAuth).toEqual(["Bearer first-token", "Bearer second-token"]);
  });

  it("should await an async token provider", async () => {
    let capturedAuth = "";
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces", ({ request }) => {
        capturedAuth = request.headers.get("authorization") ?? "";
        return HttpResponse.json({ spaces: [] });
      }),
    );

    const client = createManagementApiClient({
      oauthToken: async () => "refreshed-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });

    await client.spaces.list();

    expect(capturedAuth).toBe("Bearer refreshed-token");
  });

  it("should reject with a token provider failure when throwOnError is true", async () => {
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces", () => HttpResponse.json({ spaces: [] })),
    );

    const client = createManagementApiClient({
      oauthToken: () => {
        throw new Error("Your OAuth session has expired.");
      },
      spaceId: 123,
      region: "eu",
      rateLimit: false,
      throwOnError: true,
    });

    await expect(client.spaces.list()).rejects.toThrow("Your OAuth session has expired.");
  });

  it("should not retry a request whose token provider failed", async () => {
    let providerCalls = 0;
    const client = createManagementApiClient({
      oauthToken: () => {
        providerCalls++;
        throw new Error("Your OAuth session has expired.");
      },
      spaceId: 123,
      region: "eu",
      rateLimit: false,
      throwOnError: true,
    });

    await expect(client.spaces.list()).rejects.toThrow("Your OAuth session has expired.");
    expect(providerCalls).toBe(1);
  });

  it("should return a token provider failure as the error cause when throwOnError is false", async () => {
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces", () => HttpResponse.json({ spaces: [] })),
    );

    const client = createManagementApiClient({
      oauthToken: () => {
        throw new Error("Your OAuth session has expired.");
      },
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });

    const result = await client.spaces.list();

    expect(result.error).toBeInstanceOf(ClientError);
    expect(result.error?.cause).toEqual(new Error("Your OAuth session has expired."));
  });

  it("should resolve a function personalAccessToken without a Bearer prefix", async () => {
    let capturedAuth = "";
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces", ({ request }) => {
        capturedAuth = request.headers.get("authorization") ?? "";
        return HttpResponse.json({ spaces: [] });
      }),
    );

    const client = createManagementApiClient({
      personalAccessToken: () => "pat-from-provider",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });

    await client.spaces.list();

    expect(capturedAuth).toBe("pat-from-provider");
  });

  describe("when the API rejects a token from a provider", () => {
    const acceptOnly = (validToken: string, seen: string[]) =>
      http.all("https://mapi.storyblok.com/v1/*", async ({ request }) => {
        const auth = request.headers.get("authorization") ?? "";
        seen.push(`${auth} ${await request.text()}`.trim());
        return auth === `Bearer ${validToken}`
          ? HttpResponse.json({ spaces: [], story: {} })
          : HttpResponse.json({ error: "Unauthorized" }, { status: 401 });
      });

    it("should retry once with the token the provider renews it to", async () => {
      const seen: string[] = [];
      server.use(acceptOnly("renewed-token", seen));
      let current = "rejected-token";
      const client = createManagementApiClient({
        oauthToken: ({ rejectedToken } = {}) => {
          if (rejectedToken === current) {
            current = "renewed-token";
          }
          return current;
        },
        spaceId: 123,
        rateLimit: false,
      });

      const result = await client.spaces.list();

      expect(result.error).toBeUndefined();
      expect(seen).toEqual(["Bearer rejected-token", "Bearer renewed-token"]);
    });

    it("should send the request body again on the retry", async () => {
      const seen: string[] = [];
      server.use(acceptOnly("renewed-token", seen));
      let current = "rejected-token";
      const client = createManagementApiClient({
        oauthToken: ({ rejectedToken } = {}) => {
          if (rejectedToken === current) {
            current = "renewed-token";
          }
          return current;
        },
        spaceId: 123,
        rateLimit: false,
      });

      await client.post("/v1/spaces/123/stories", { body: { story: { name: "Home" } } });

      expect(seen).toEqual([
        'Bearer rejected-token {"story":{"name":"Home"}}',
        'Bearer renewed-token {"story":{"name":"Home"}}',
      ]);
    });

    it("should return the 401 when the provider has no other token", async () => {
      const seen: string[] = [];
      server.use(acceptOnly("valid-token", seen));
      const client = createManagementApiClient({
        oauthToken: () => "rejected-token",
        spaceId: 123,
        rateLimit: false,
      });

      const result = await client.spaces.list();

      expect(result.error?.response.status).toBe(401);
      expect(seen).toEqual(["Bearer rejected-token"]);
    });

    it("should retry only once when the renewed token is rejected as well", async () => {
      const seen: string[] = [];
      server.use(acceptOnly("valid-token", seen));
      let renewals = 0;
      const client = createManagementApiClient({
        oauthToken: ({ rejectedToken } = {}) =>
          rejectedToken ? `renewed-token-${++renewals}` : "rejected-token",
        spaceId: 123,
        rateLimit: false,
      });

      const result = await client.spaces.list();

      expect(result.error?.response.status).toBe(401);
      expect(seen).toEqual(["Bearer rejected-token", "Bearer renewed-token-1"]);
    });

    it("should fail with the provider's error when it cannot renew the token", async () => {
      const seen: string[] = [];
      server.use(acceptOnly("valid-token", seen));
      const client = createManagementApiClient({
        oauthToken: ({ rejectedToken } = {}) => {
          if (rejectedToken) {
            throw new Error("Your OAuth session has expired.");
          }
          return "rejected-token";
        },
        spaceId: 123,
        rateLimit: false,
        throwOnError: true,
      });

      await expect(client.spaces.list()).rejects.toThrow("Your OAuth session has expired.");
      expect(seen).toEqual(["Bearer rejected-token"]);
    });

    it("should admit the retry through the rate limiter", async () => {
      server.use(acceptOnly("renewed-token", []));
      let acquired = 0;
      let released = 0;
      const limiter: RateLimiter = {
        acquire: async () => {
          acquired++;
        },
        release: () => {
          released++;
        },
      };
      let current = "rejected-token";
      const client = createManagementApiClient({
        oauthToken: ({ rejectedToken } = {}) => {
          if (rejectedToken === current) {
            current = "renewed-token";
          }
          return current;
        },
        spaceId: 123,
        rateLimit: { limiter },
      });

      await client.spaces.list();

      expect(acquired).toBe(2);
      expect(released).toBe(2);
    });

    it("should not spend the request timeout on renewing the token", async () => {
      server.use(acceptOnly("renewed-token", []));
      const client = createManagementApiClient({
        oauthToken: async ({ rejectedToken } = {}) => {
          if (rejectedToken) {
            // Renewing can wait for another process that holds the credentials lock.
            await new Promise((resolve) => setTimeout(resolve, 300));
            return "renewed-token";
          }
          return "rejected-token";
        },
        spaceId: 123,
        rateLimit: false,
        timeout: 150,
      });

      const result = await client.spaces.list();

      expect(result.error).toBeUndefined();
    });

    it("should not spend the request timeout on admitting the retry", async () => {
      server.use(acceptOnly("renewed-token", []));
      let acquired = 0;
      const limiter: RateLimiter = {
        acquire: async () => {
          if (++acquired === 2) {
            await new Promise((resolve) => setTimeout(resolve, 300));
          }
        },
      };
      let current = "rejected-token";
      const client = createManagementApiClient({
        oauthToken: ({ rejectedToken } = {}) => {
          if (rejectedToken === current) {
            current = "renewed-token";
          }
          return current;
        },
        spaceId: 123,
        rateLimit: { limiter },
        timeout: 150,
      });

      const result = await client.spaces.list();

      expect(result.error).toBeUndefined();
    });

    it("should release the retry's slot when the provider fails to renew the token", async () => {
      server.use(acceptOnly("valid-token", []));
      let acquired = 0;
      let released = 0;
      const limiter: RateLimiter = {
        acquire: async () => {
          acquired++;
        },
        release: () => {
          released++;
        },
      };
      const client = createManagementApiClient({
        oauthToken: ({ rejectedToken } = {}) => {
          if (rejectedToken) {
            throw new Error("Your OAuth session has expired.");
          }
          return "rejected-token";
        },
        spaceId: 123,
        rateLimit: { limiter },
      });

      await client.spaces.list();

      expect(released).toBe(acquired);
    });

    it.each([
      "Unauthorized. Your user must have 2FA activated for the current space.",
      "Password reset required. Please check your email for instructions to reset your password.",
    ])("should not renew the token when the 401 names another cause: %s", async (message) => {
      server.use(
        http.get("https://mapi.storyblok.com/v1/spaces", () =>
          HttpResponse.json({ error: message }, { status: 401 }),
        ),
      );
      const rejectedTokens: string[] = [];
      const client = createManagementApiClient({
        oauthToken: ({ rejectedToken } = {}) => {
          if (rejectedToken) {
            rejectedTokens.push(rejectedToken);
          }
          return "valid-token";
        },
        spaceId: 123,
        rateLimit: false,
      });

      const result = await client.spaces.list();

      expect(rejectedTokens).toEqual([]);
      expect(result.error?.response.status).toBe(401);
      expect(result.error?.response.data).toEqual({ error: message });
    });

    it("should keep the configured retry limit for a request with a token provider", async () => {
      let attempts = 0;
      server.use(
        http.get("https://mapi.storyblok.com/v1/spaces", () => {
          attempts++;
          return new HttpResponse(null, { status: 429 });
        }),
      );
      const client = createManagementApiClient({
        oauthToken: () => "valid-token",
        spaceId: 123,
        rateLimit: false,
        retry: { limit: 1, statusCodes: [429], methods: ["get"], backoffLimit: 0 },
      });

      await client.spaces.list();

      expect(attempts).toBe(2);
    });

    it("should renew the token even when HTTP retries are disabled", async () => {
      const seen: string[] = [];
      server.use(acceptOnly("renewed-token", seen));
      let current = "rejected-token";
      const client = createManagementApiClient({
        oauthToken: ({ rejectedToken } = {}) => {
          if (rejectedToken === current) {
            current = "renewed-token";
          }
          return current;
        },
        spaceId: 123,
        rateLimit: false,
        retry: { limit: 0 },
      });

      const result = await client.spaces.list();

      expect(result.error).toBeUndefined();
      expect(seen).toEqual(["Bearer rejected-token", "Bearer renewed-token"]);
    });

    it("should leave every configured retry to failures after renewing the token", async () => {
      const seen: string[] = [];
      let throttled = 0;
      server.use(
        http.get("https://mapi.storyblok.com/v1/spaces", ({ request }) => {
          const auth = request.headers.get("authorization") ?? "";
          seen.push(auth);
          if (auth !== "Bearer renewed-token") {
            return HttpResponse.json({ error: "Unauthorized" }, { status: 401 });
          }
          return ++throttled <= 2
            ? new HttpResponse(null, { status: 429 })
            : HttpResponse.json({ spaces: [] });
        }),
      );
      let current = "rejected-token";
      const client = createManagementApiClient({
        oauthToken: ({ rejectedToken } = {}) => {
          if (rejectedToken === current) {
            current = "renewed-token";
          }
          return current;
        },
        spaceId: 123,
        rateLimit: false,
        retry: { limit: 2, statusCodes: [429], methods: ["get"], backoffLimit: 0 },
      });

      const result = await client.spaces.list();

      expect(result.error).toBeUndefined();
      expect(seen).toEqual([
        "Bearer rejected-token",
        "Bearer renewed-token",
        "Bearer renewed-token",
        "Bearer renewed-token",
      ]);
    });

    describe("with retry options passed for one request", () => {
      const callRetry = { limit: 2, methods: ["get"], statusCodes: [429], backoffLimit: 0 };

      it("should still renew the token", async () => {
        const seen: string[] = [];
        server.use(acceptOnly("renewed-token", seen));
        let current = "rejected-token";
        const client = createManagementApiClient({
          oauthToken: ({ rejectedToken } = {}) => {
            if (rejectedToken === current) {
              current = "renewed-token";
            }
            return current;
          },
          spaceId: 123,
          rateLimit: false,
        });

        const result = await client.get("/v1/spaces", {
          fetchOptions: { retry: { ...callRetry, limit: 0 } },
        });

        expect(result.error).toBeUndefined();
        expect(seen).toEqual(["Bearer rejected-token", "Bearer renewed-token"]);
      });

      it("should not retry a request whose token provider failed", async () => {
        const seen: string[] = [];
        server.use(acceptOnly("valid-token", seen));
        let providerCalls = 0;
        const client = createManagementApiClient({
          oauthToken: ({ rejectedToken } = {}) => {
            providerCalls++;
            if (rejectedToken) {
              throw new Error("Your OAuth session has expired.");
            }
            return "rejected-token";
          },
          spaceId: 123,
          rateLimit: false,
          throwOnError: true,
        });

        await expect(
          client.get("/v1/spaces", {
            fetchOptions: { retry: { ...callRetry, shouldRetry: () => undefined } },
          }),
        ).rejects.toThrow("Your OAuth session has expired.");
        expect(providerCalls).toBe(2);
        expect(seen).toEqual(["Bearer rejected-token"]);
      });

      it("should keep the request's own retry decision", async () => {
        let attempts = 0;
        server.use(
          http.get("https://mapi.storyblok.com/v1/spaces", () => {
            attempts++;
            return new HttpResponse(null, { status: 429 });
          }),
        );
        const client = createManagementApiClient({
          oauthToken: () => "valid-token",
          spaceId: 123,
          rateLimit: false,
        });

        await client.get("/v1/spaces", {
          fetchOptions: { retry: { ...callRetry, shouldRetry: () => false } },
        });

        expect(attempts).toBe(1);
      });
    });
  });

  it("should not double-prefix Bearer when oauthToken already includes it", async () => {
    let capturedAuth = "";
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces", ({ request }) => {
        capturedAuth = request.headers.get("authorization") ?? "";
        return HttpResponse.json({ spaces: [] });
      }),
    );

    const client = createManagementApiClient({
      oauthToken: "Bearer my-oauth-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });

    await client.spaces.list();

    expect(capturedAuth).toBe("Bearer my-oauth-token");
  });

  it("should keep each client instance independent", async () => {
    const requestsByToken: string[] = [];
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces", ({ request }) => {
        requestsByToken.push(request.headers.get("authorization") ?? "");
        return HttpResponse.json({ spaces: [] });
      }),
    );

    const client1 = createManagementApiClient({
      personalAccessToken: "token-a",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });
    const client2 = createManagementApiClient({
      personalAccessToken: "token-b",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });

    await client1.spaces.list();
    await client2.spaces.list();

    expect(requestsByToken).toEqual(["token-a", "token-b"]);
  });
});

describe("createManagementApiClient - HTTP method helpers", () => {
  it("should send a GET request and return data", async () => {
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/123/custom", () =>
        HttpResponse.json({ result: "ok" }),
      ),
    );

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });

    const result = await client.get<{ result: string }>("/v1/spaces/123/custom");

    expect(result.error).toBeUndefined();
    expect(result.data).toEqual({ result: "ok" });
  });

  it("should forward query params", async () => {
    let capturedUrl = "";
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/123/custom", ({ request }) => {
        capturedUrl = request.url;
        return HttpResponse.json({});
      }),
    );

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });

    await client.get("/v1/spaces/123/custom", { query: { page: 2 } });

    expect(capturedUrl).toContain("page=2");
  });

  describe("query parameter names", () => {
    const requestUrlOf = async (query: Record<string, unknown>) => {
      let capturedUrl = "";
      server.use(
        http.get("https://mapi.storyblok.com/v1/spaces/123/custom", ({ request }) => {
          capturedUrl = request.url;
          return HttpResponse.json({});
        }),
      );
      const client = createManagementApiClient({
        personalAccessToken: "test-token",
        spaceId: 123,
        region: "eu",
        rateLimit: false,
      });

      await client.get("/v1/spaces/123/custom", { query });

      return new URL(capturedUrl);
    };

    it.each(["x&page", "a=b", "a#b", "a b"])(
      "should send a parameter named %j as one parameter",
      async (name) => {
        const url = await requestUrlOf({ [name]: "1" });

        expect([...url.searchParams]).toEqual([[name, "1"]]);
      },
    );

    it("should send nested filters in raw bracket notation", async () => {
      const url = await requestUrlOf({
        filter_query: { component: { in: "hero" }, __or: [{ a: { is: "true" } }] },
      });

      expect(url.search).toBe("?filter_query[component][in]=hero&filter_query[__or][][a][is]=true");
    });
  });

  it("should send a POST request with body", async () => {
    let capturedBody: unknown;
    server.use(
      http.post("https://mapi.storyblok.com/v1/spaces/123/custom", async ({ request }) => {
        capturedBody = await request.json();
        return HttpResponse.json({ created: true });
      }),
    );

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });

    const result = await client.post<{ created: boolean }>("/v1/spaces/123/custom", {
      body: { name: "test" },
    });

    expect(result.error).toBeUndefined();
    expect(result.data).toEqual({ created: true });
    expect(capturedBody).toEqual({ name: "test" });
  });

  it("should send a PUT request with body", async () => {
    let capturedBody: unknown;
    server.use(
      http.put("https://mapi.storyblok.com/v1/spaces/123/custom/1", async ({ request }) => {
        capturedBody = await request.json();
        return HttpResponse.json({ updated: true });
      }),
    );

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });

    const result = await client.put<{ updated: boolean }>("/v1/spaces/123/custom/1", {
      body: { name: "updated" },
    });

    expect(result.error).toBeUndefined();
    expect(result.data).toEqual({ updated: true });
    expect(capturedBody).toEqual({ name: "updated" });
  });

  it("should send a PATCH request with body", async () => {
    let capturedBody: unknown;
    server.use(
      http.patch("https://mapi.storyblok.com/v1/spaces/123/custom/1", async ({ request }) => {
        capturedBody = await request.json();
        return HttpResponse.json({ patched: true });
      }),
    );

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });

    const result = await client.patch<{ patched: boolean }>("/v1/spaces/123/custom/1", {
      body: { name: "patched" },
    });

    expect(result.error).toBeUndefined();
    expect(result.data).toEqual({ patched: true });
    expect(capturedBody).toEqual({ name: "patched" });
  });

  it("should send a DELETE request", async () => {
    let deleteCalled = false;
    server.use(
      http.delete("https://mapi.storyblok.com/v1/spaces/123/custom/1", () => {
        deleteCalled = true;
        return HttpResponse.json({});
      }),
    );

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });

    const result = await client.delete("/v1/spaces/123/custom/1");

    expect(result.error).toBeUndefined();
    expect(deleteCalled).toBe(true);
  });

  it("should return error on non-2xx response", async () => {
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/123/custom", () =>
        HttpResponse.json({ error: "Not Found" }, { status: 404 }),
      ),
    );

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });

    const result = await client.get("/v1/spaces/123/custom");

    expect(result.error).toBeDefined();
    expect(result.data).toBeUndefined();
    expect(result.response.status).toBe(404);
  });

  it("should return a synthetic response for transport failures", async () => {
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/123/custom", () => HttpResponse.error()),
    );

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
      retry: { limit: 0 },
    });

    const result = await client.get("/v1/spaces/123/custom");

    expect(result.error).toBeDefined();
    // ApiResponse types `error` as `ClientError` unconditionally — a transport failure
    // has to be wrapped to match, not passed through as the raw `TypeError`, or code
    // written against the documented type (e.g. `result.error?.response.status`) throws
    // at runtime on exactly the failure case this guards.
    expect(result.error).toBeInstanceOf(ClientError);
    expect(result.error?.response.status).toBe(0);
    expect(result.data).toBeUndefined();
    expect(result.response.status).toBe(0);
  });

  it("should keep the original error when baseUrl is unparseable on a transport failure", async () => {
    // A malformed `baseUrl` makes the generated client's own `Request` construction
    // throw before a request/response ever exists, so the fallback below has to build
    // its own placeholder `Request` from that same broken `baseUrl` — and must not let
    // that throw too, or it silently replaces `result.error.cause` (with the full
    // attempted URL) with a less useful "baseUrl is invalid" error instead.
    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      baseUrl: "not a url",
      rateLimit: false,
      retry: { limit: 0 },
    });

    const result = await client.get("/v1/spaces/123/custom");

    expect(result.error).toBeDefined();
    expect((result.error?.cause as Error | undefined)?.message).toContain("custom");
    expect(result.request).toBeInstanceOf(Request);
  });
});

describe("createManagementApiClient - spaceId injection", () => {
  it("should inject spaceId from config into request path", async () => {
    let capturedUrl = "";
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/:space_id/stories", ({ request }) => {
        capturedUrl = new URL(request.url).pathname;
        return HttpResponse.json({ stories: [] });
      }),
    );

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 42,
      rateLimit: false,
    });

    await client.stories.list();
    expect(capturedUrl).toBe("/v1/spaces/42/stories");
  });
});

describe("createManagementApiClient - rate limit slot", () => {
  it("should hold throttle slot during the request", async () => {
    vi.useFakeTimers();
    let concurrentRequests = 0;
    let maxConcurrent = 0;

    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces", async () => {
        concurrentRequests++;
        maxConcurrent = Math.max(maxConcurrent, concurrentRequests);
        await new Promise((resolve) => setTimeout(resolve, 100));
        concurrentRequests--;
        return HttpResponse.json({ spaces: [] });
      }),
    );

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      rateLimit: 2,
    });

    // Fire 5 requests simultaneously
    const promises = Array.from({ length: 5 }, () => client.spaces.list());
    await vi.runAllTimersAsync();
    await Promise.all(promises);

    expect(maxConcurrent).toBeLessThanOrEqual(2);
  });
});

describe("createManagementApiClient - throwOnError", () => {
  it("should return error in response when throwOnError is false (default)", async () => {
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces", () => {
        return HttpResponse.json({ error: "Unauthorized" }, { status: 401 });
      }),
    );
    const client = createManagementApiClient({
      personalAccessToken: "invalid-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });

    const result = await client.spaces.list();

    expect(result.error).toBeDefined();
    expect(result.data).toBeUndefined();
    expect(result.response.status).toBe(401);
  });

  it("should throw error when throwOnError is true", async () => {
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces", () => {
        return HttpResponse.json({ error: "Unauthorized" }, { status: 401 });
      }),
    );
    const client = createManagementApiClient({
      personalAccessToken: "invalid-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
      throwOnError: true,
    });

    await expect(client.spaces.list()).rejects.toThrow();
  });

  it("should preserve the original error as cause when throwOnError is true", async () => {
    server.use(http.get("https://mapi.storyblok.com/v1/spaces", () => HttpResponse.error()));
    const client = createManagementApiClient({
      personalAccessToken: "invalid-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
      throwOnError: true,
      retry: { limit: 0 },
    });

    await expect(client.spaces.list()).rejects.toMatchObject({
      cause: expect.anything(),
    });
  });

  it("should allow overriding throwOnError per resource method call", async () => {
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces", () => {
        return HttpResponse.json({ error: "Unauthorized" }, { status: 401 });
      }),
    );
    const client = createManagementApiClient({
      personalAccessToken: "invalid-token",
      spaceId: 123,
      region: "eu",
      rateLimit: false,
    });

    await expect(client.spaces.list({ throwOnError: true })).rejects.toThrow();
  });
});

describe("createManagementApiClient - rejected credentials", () => {
  const respondWith = (status: number, body: Record<string, string> | string) =>
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces", () => HttpResponse.json(body, { status })),
    );
  const client = () =>
    createManagementApiClient({
      personalAccessToken: "token",
      region: "eu",
      rateLimit: false,
      retry: { limit: 0 },
    });

  it("should flag a 401 that rejects the credential", async () => {
    respondWith(401, { error: "Unauthorized" });

    const result = await client().spaces.list();

    expect(result.error?.credentialRejected).toBe(true);
  });

  it("should flag the thrown error as well", async () => {
    respondWith(401, { error: "Unauthorized" });

    await expect(client().spaces.list({ throwOnError: true })).rejects.toMatchObject({
      credentialRejected: true,
    });
  });

  it.each([
    [401, { error: "Unauthorized. Your user must have 2FA activated for the current space." }],
    [401, { error: "Password reset required." }],
    [401, "Unauthorized"],
    [403, { error: "Unauthorized" }],
  ])("should not flag a %i with %j", async (status, body) => {
    respondWith(status, body);

    const result = await client().spaces.list();

    expect(result.error?.credentialRejected).toBe(false);
  });

  it("should not flag a transport failure", async () => {
    server.use(http.get("https://mapi.storyblok.com/v1/spaces", () => HttpResponse.error()));

    const result = await client().spaces.list();

    expect(result.error?.credentialRejected).toBe(false);
  });
});

describe("createManagementApiClient rate limiting", () => {
  it("should not spend the request timeout on time queued behind the rate limit", async () => {
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/123/stories", () =>
        HttpResponse.json({ stories: [] }),
      ),
    );

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      // Three requests at one per second outlast the timeout while waiting
      // their turn, though none of them is itself slow.
      rateLimit: { requestsPerSecond: 1, adaptive: false },
      timeout: 1000,
    });

    const results = await Promise.allSettled([
      client.stories.list(),
      client.stories.list(),
      client.stories.list(),
    ]);

    expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
  });

  it("should route real requests through a custom limiter", async () => {
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/123/stories", () =>
        HttpResponse.json({ stories: [] }),
      ),
    );
    const acquired: RateLimitContext[] = [];
    const released: RateLimitContext[] = [];
    const limiter: RateLimiter = {
      acquire: async (context) => {
        acquired.push(context);
      },
      release: (context) => {
        released.push(context);
      },
    };

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      rateLimit: { limiter },
    });
    await client.stories.list();

    expect(acquired).toHaveLength(1);
    expect(acquired[0]).toMatchObject({ bucket: "management-api", limit: 6 });
    expect(released).toHaveLength(1);
  });

  it("should resolve a token provider only after the limiter admits the request", async () => {
    let capturedAuth = "";
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/123/stories", ({ request }) => {
        capturedAuth = request.headers.get("authorization") ?? "";
        return HttpResponse.json({ stories: [] });
      }),
    );
    let token = "token-while-queued";
    const limiter: RateLimiter = {
      acquire: async () => {
        // The token is refreshed while the request waits for admission.
        token = "token-after-admission";
      },
    };

    const client = createManagementApiClient({
      oauthToken: () => token,
      spaceId: 123,
      rateLimit: { limiter },
    });
    await client.stories.list();

    expect(capturedAuth).toBe("Bearer token-after-admission");
  });

  it("should release the admitted slot when the token provider fails", async () => {
    let acquired = 0;
    let released = 0;
    const limiter: RateLimiter = {
      acquire: async () => {
        acquired++;
      },
      release: () => {
        released++;
      },
    };

    const client = createManagementApiClient({
      oauthToken: () => {
        throw new Error("Your OAuth session has expired.");
      },
      spaceId: 123,
      rateLimit: { limiter },
    });
    await client.stories.list();

    expect(acquired).toBe(1);
    expect(released).toBe(1);
  });

  it("should fail without retrying and release the slot when a token provider returns no string", async () => {
    let acquired = 0;
    let released = 0;
    const limiter: RateLimiter = {
      acquire: async () => {
        acquired++;
      },
      release: () => {
        released++;
      },
    };
    const client = createManagementApiClient({
      // A corrupt credentials file can hand a provider a non-string token.
      oauthToken: () => 42 as unknown as string,
      spaceId: 123,
      rateLimit: { limiter },
    });

    const result = await client.stories.list();

    expect(result.error).toBeInstanceOf(ClientError);
    expect(acquired).toBe(1);
    expect(released).toBe(1);
  });

  it("should report a throttled response to the limiter even when a retry succeeds", async () => {
    let attempt = 0;
    server.use(
      http.get("https://mapi.storyblok.com/v1/spaces/123/stories", () => {
        attempt++;
        return attempt === 1
          ? new HttpResponse(null, { status: 429 })
          : HttpResponse.json({ stories: [] });
      }),
    );
    const statuses: number[] = [];
    const limiter: RateLimiter = {
      acquire: () => Promise.resolve(),
      recordResponse: (_context, response) => {
        statuses.push(response.status);
      },
    };

    const client = createManagementApiClient({
      personalAccessToken: "test-token",
      spaceId: 123,
      rateLimit: { limiter },
      retry: { limit: 1, statusCodes: [429], methods: ["get"] },
    });
    await client.stories.list();

    // The 429 the retry replaced is the signal a limiter has to act on; only
    // the final 200 would ever reach a caller.
    expect(statuses).toEqual([429, 200]);
  });
});

/** A fresh module instance, so the once-per-process warning has not fired yet. */
const importFreshCreateManagementApiClient = async () => {
  vi.resetModules();
  const { createManagementApiClient: freshCreateManagementApiClient } = await import("./index");
  return freshCreateManagementApiClient;
};

describe("createManagementApiClient with the removed rateLimit.maxConcurrency option", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("should warn once across clients that the option is ignored", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const freshCreateManagementApiClient = await importFreshCreateManagementApiClient();
    const firstConfig = {
      personalAccessToken: "token-1",
      rateLimit: { maxConcurrency: 5, adaptive: false },
    };
    const secondConfig = {
      personalAccessToken: "token-2",
      rateLimit: { maxConcurrency: 10, adaptive: false },
    };

    freshCreateManagementApiClient(firstConfig);
    freshCreateManagementApiClient(secondConfig);

    expect(warn).toHaveBeenCalledOnce();
    const message = warn.mock.calls[0]?.[0];
    expect(message).toMatch(
      /^\[storyblok\/management-api-client\] The `rateLimit.maxConcurrency` option was removed/,
    );
    expect(message).toContain("`rateLimit.requestsPerSecond`");
  });

  it.each<RateLimitConfig | number | false | undefined>([
    { requestsPerSecond: 5 },
    5,
    false,
    undefined,
  ])("should not warn when rateLimit is %j", async (rateLimit) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const freshCreateManagementApiClient = await importFreshCreateManagementApiClient();

    freshCreateManagementApiClient({ personalAccessToken: "token-1", rateLimit });

    expect(warn).not.toHaveBeenCalled();
  });

  it("should pace requests at the default rate instead of the removed option", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const contexts: RateLimitContext[] = [];
    const limiter: RateLimiter = {
      acquire: async (context) => {
        contexts.push(context);
      },
    };
    server.use(http.get("https://mapi.storyblok.com/v1/spaces", () => HttpResponse.json({})));
    const config = { personalAccessToken: "token-1", rateLimit: { maxConcurrency: 2, limiter } };
    const client = createManagementApiClient(config);

    await client.spaces.list();

    expect(contexts[0]?.limit).toBe(6);
  });
});
