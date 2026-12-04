import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { setupServer } from "msw/node";
import { delay, http, HttpResponse } from "msw";
import { createApiClient } from "../index";

const server = setupServer();

beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe("links.list()", () => {
  it("should not learn the cv a cache-busting links request was redirected to", async () => {
    const CURRENT_CV = "2000";
    const storyUrls: string[] = [];
    server.use(
      http.get("https://api.storyblok.com/v2/cdn/links", ({ request }) => {
        const url = new URL(request.url);
        // The edge redirects a cv it does not hold to the current version.
        if (url.searchParams.get("cv") !== CURRENT_CV) {
          url.searchParams.set("cv", CURRENT_CV);
          return HttpResponse.redirect(url.toString(), 301);
        }
        // `/cdn/links` responses carry no cv of their own.
        return HttpResponse.json({ links: {} });
      }),
      http.get("https://api.storyblok.com/v2/cdn/stories", ({ request }) => {
        storyUrls.push(request.url);
        return HttpResponse.json({ stories: [], cv: Number(CURRENT_CV) });
      }),
    );
    const client = createApiClient({ accessToken: "links-cache-bust-token" });

    await client.links.list({ query: { cv: 9_999_999_999 } });
    await client.stories.list();

    expect(new URL(storyUrls[0] ?? "").searchParams.has("cv")).toBe(false);
  });

  it("should learn the cv a links request was redirected to once a cv is known", async () => {
    let currentCv = 1000;
    const storyRequests: URL[] = [];
    const redirectToCurrentCv = (request: Request) => {
      const url = new URL(request.url);
      if (url.searchParams.get("cv") === String(currentCv)) {
        return undefined;
      }
      url.searchParams.set("cv", String(currentCv));
      return HttpResponse.redirect(url.toString(), 301);
    };
    server.use(
      http.get(
        "https://api.storyblok.com/v2/cdn/links",
        ({ request }) => redirectToCurrentCv(request) ?? HttpResponse.json({ links: {} }),
      ),
      http.get("https://api.storyblok.com/v2/cdn/stories", ({ request }) => {
        storyRequests.push(new URL(request.url));
        return redirectToCurrentCv(request) ?? HttpResponse.json({ stories: [], cv: currentCv });
      }),
    );
    const client = createApiClient({ accessToken: "links-learn-known-cv-token" });
    await client.stories.list();

    currentCv = 2000; // content was published
    await client.links.list();
    storyRequests.length = 0;
    await client.stories.list({ query: { page: 2 } });

    expect(storyRequests.map((url) => url.searchParams.get("cv"))).toEqual(["2000"]);
  });

  it("should not make story reads wait for a links read while no cv is known", async () => {
    const CURRENT_CV = "2000";
    let openLinksGate = () => {};
    const linksGate = new Promise<void>((resolve) => {
      openLinksGate = resolve;
    });
    const storyCvs: (string | null)[] = [];
    server.use(
      http.get("https://api.storyblok.com/v2/cdn/links", async () => {
        await linksGate;
        return HttpResponse.json({ links: {} });
      }),
      http.get("https://api.storyblok.com/v2/cdn/stories", ({ request }) => {
        const url = new URL(request.url);
        storyCvs.push(url.searchParams.get("cv"));
        if (url.searchParams.get("cv") !== CURRENT_CV) {
          url.searchParams.set("cv", CURRENT_CV);
          return HttpResponse.redirect(url.toString(), 301);
        }
        return HttpResponse.json({ stories: [], cv: Number(CURRENT_CV) });
      }),
    );
    const client = createApiClient({ accessToken: "links-no-discovery-token" });

    const links = client.links.list();
    const stories = Promise.all([
      client.stories.list(),
      client.stories.list({ query: { starts_with: "blog/" } }),
    ]).then(() => "answered");
    // Well below the 2 s a read waits for a discovering one.
    const outcome = await Promise.race([
      stories,
      new Promise((resolve) => setTimeout(resolve, 500, "waited")),
    ]);
    openLinksGate();
    await Promise.all([links, stories]);

    expect(outcome).toBe("answered");
    // The first story read discovers the cv and the second one waits for it.
    expect(storyCvs).toEqual([null, CURRENT_CV, CURRENT_CV]);
  });

  it("should keep caching data sources whose cv is older than one a links read was redirected to", async () => {
    let datasourceRequests = 0;
    server.use(
      http.get("https://api.storyblok.com/v2/cdn/links", ({ request }) => {
        const url = new URL(request.url);
        if (url.searchParams.get("cv") !== "200") {
          url.searchParams.set("cv", "200");
          return HttpResponse.redirect(url.toString(), 301);
        }
        return HttpResponse.json({ links: {} });
      }),
      // Never redirected, so the edge keeps serving the body cv it cached.
      http.get("https://api.storyblok.com/v2/cdn/datasources", () => {
        datasourceRequests++;
        return HttpResponse.json({ datasources: [], cv: 100 });
      }),
    );
    const client = createApiClient({ accessToken: "links-datasources-token" });

    await client.links.list();
    await client.datasources.list();
    await client.datasources.list();

    expect(datasourceRequests).toBe(1);
  });

  it("should keep caching stories after a links read in flight across a publish", async () => {
    let currentCv = 100;
    const storyUrls: string[] = [];
    const redirectToCurrentCv = (request: Request) => {
      const url = new URL(request.url);
      if (url.searchParams.has("cv")) {
        return undefined;
      }
      url.searchParams.set("cv", String(currentCv));
      return HttpResponse.redirect(url.toString(), 301);
    };
    server.use(
      http.get("https://api.storyblok.com/v2/cdn/links", async ({ request }) => {
        await delay(50);
        return redirectToCurrentCv(request) ?? HttpResponse.json({ links: {} });
      }),
      http.get("https://api.storyblok.com/v2/cdn/stories", ({ request }) => {
        storyUrls.push(request.url);
        const cv = Number(new URL(request.url).searchParams.get("cv"));
        return redirectToCurrentCv(request) ?? HttpResponse.json({ stories: [], cv });
      }),
    );
    const client = createApiClient({ accessToken: "links-in-flight-token" });

    const links = client.links.list();
    await client.stories.list();
    currentCv = 101; // content was published
    await links;
    storyUrls.length = 0;
    await client.stories.list({ query: { starts_with: "blog/" } });
    await client.stories.list({ query: { starts_with: "blog/" } });

    expect(storyUrls).toHaveLength(1);
  });

  it("should keep caching after a query parameter name smuggles in a cv", async () => {
    const CURRENT_CV = "2000";
    const storyUrls: string[] = [];
    const currentCvRedirect = (request: Request) => {
      const url = new URL(request.url);
      // The edge serves the last cv and redirects one it does not hold to the current one.
      const cvs = url.searchParams.getAll("cv");
      if (cvs[cvs.length - 1] === CURRENT_CV) {
        return undefined;
      }
      url.searchParams.set("cv", CURRENT_CV);
      return HttpResponse.redirect(url.toString(), 301);
    };
    server.use(
      http.get("https://api.storyblok.com/v2/cdn/links", ({ request }) => {
        return currentCvRedirect(request) ?? HttpResponse.json({ links: {} });
      }),
      http.get("https://api.storyblok.com/v2/cdn/stories", ({ request }) => {
        storyUrls.push(request.url);
        return (
          currentCvRedirect(request) ?? HttpResponse.json({ stories: [], cv: Number(CURRENT_CV) })
        );
      }),
    );
    const client = createApiClient({ accessToken: "links-smuggled-cv-token" });

    await client.stories.list();
    await client.get("v2/cdn/links", {
      query: { version: "published", "x&cv": String(Number.MAX_SAFE_INTEGER) },
    });
    storyUrls.length = 0;
    await client.stories.list();
    await client.stories.list({ query: { starts_with: "blog/" } });
    await client.stories.list({ query: { starts_with: "blog/" } });

    expect(storyUrls).toHaveLength(1);
    expect(new URL(storyUrls[0] ?? "").searchParams.get("cv")).toBe(CURRENT_CV);
  });

  it("should not learn the cv it was redirected to while none is known", async () => {
    const CURRENT_CV = "2000";
    const linkUrls: string[] = [];
    server.use(
      http.get("https://api.storyblok.com/v2/cdn/links", ({ request }) => {
        linkUrls.push(request.url);
        const url = new URL(request.url);
        if (url.searchParams.get("cv") !== CURRENT_CV) {
          url.searchParams.set("cv", CURRENT_CV);
          return HttpResponse.redirect(url.toString(), 301);
        }
        return HttpResponse.json({ links: {} });
      }),
    );
    const client = createApiClient({ accessToken: "links-only-learn-token" });

    await client.links.list();
    await client.links.list({ query: { starts_with: "blog/" } });

    // Both requests go out without a cv and are redirected to the current one.
    expect(linkUrls).toHaveLength(4);
    expect(new URL(linkUrls[2] ?? "").searchParams.has("cv")).toBe(false);
  });

  it("should not send a draft request's cv on later published requests", async () => {
    const CURRENT_CV = "2000";
    const storyUrls: string[] = [];
    server.use(
      http.get("https://api.storyblok.com/v2/cdn/links", () => {
        // Drafts are never redirected, so the URL keeps the caller's cv.
        return HttpResponse.json({ links: {} });
      }),
      http.get("https://api.storyblok.com/v2/cdn/stories", ({ request }) => {
        const url = new URL(request.url);
        if (url.searchParams.get("cv") !== CURRENT_CV) {
          url.searchParams.set("cv", CURRENT_CV);
          return HttpResponse.redirect(url.toString(), 301);
        }
        storyUrls.push(request.url);
        return HttpResponse.json({ stories: [], cv: Number(CURRENT_CV) });
      }),
    );
    const client = createApiClient({ accessToken: "links-draft-cv-token" });

    await client.links.list({ query: { version: "draft", cv: 9_999_999_999 } });
    await client.stories.list();
    await client.stories.list();

    expect(storyUrls).toHaveLength(1);
    expect(new URL(storyUrls[0] ?? "").searchParams.get("cv")).toBe(CURRENT_CV);
  });

  it("should successfully retrieve multiple links", async () => {
    server.use(
      http.get("https://api.storyblok.com/v2/cdn/links", () => {
        return HttpResponse.json({ links: {}, cv: 1 });
      }),
    );
    const client = createApiClient({
      accessToken: "test-token",
    });

    const result = await client.links.list();

    expect(result.error).toBeUndefined();
    expect(typeof result.data?.links).toBe("object");
  });

  it("should return links as a record of link objects", async () => {
    const linkUuid = "abc-123";
    server.use(
      http.get("https://api.storyblok.com/v2/cdn/links", () => {
        return HttpResponse.json({
          links: {
            [linkUuid]: {
              id: 1,
              uuid: linkUuid,
              slug: "home",
              path: "",
              name: "Home",
              is_folder: false,
              published: true,
              is_startpage: true,
              position: 0,
              real_path: "/home",
            },
          },
          cv: 1,
        });
      }),
    );
    const client = createApiClient({
      accessToken: "test-token",
    });

    const result = await client.links.list();

    expect(result.error).toBeUndefined();
    expect(result.data?.links[linkUuid]).toBeDefined();
    expect(result.data?.links[linkUuid]?.uuid).toBe(linkUuid);
    expect(result.data?.links[linkUuid]?.slug).toBe("home");
  });

  it("should return error on 401", async () => {
    server.use(
      http.get("https://api.storyblok.com/v2/cdn/links", () => {
        return HttpResponse.json({ error: "Unauthorized" }, { status: 401 });
      }),
    );
    const client = createApiClient({
      accessToken: "invalid-token",
    });

    const result = await client.links.list();

    expect(result.error).toBeDefined();
    expect(result.data).toBeUndefined();
    expect(result.response.status).toBe(401);
  });

  it("should use in-memory cache for second call", async () => {
    let requestCount = 0;
    server.use(
      http.get("https://api.storyblok.com/v2/cdn/links", () => {
        requestCount++;
        return HttpResponse.json({
          links: {},
          cv: 1,
        });
      }),
    );
    const client = createApiClient({
      accessToken: "test-token",
    });

    await client.links.list({ query: { version: "published" } });
    await client.links.list({ query: { version: "published" } });

    expect(requestCount).toBe(1);
  });

  it("should not cache draft requests", async () => {
    let requestCount = 0;
    server.use(
      http.get("https://api.storyblok.com/v2/cdn/links", () => {
        requestCount++;
        return HttpResponse.json({ links: {} });
      }),
    );
    const client = createApiClient({
      accessToken: "test-token",
    });

    await client.links.list({ query: { version: "draft" } });
    await client.links.list({ query: { version: "draft" } });

    expect(requestCount).toBe(2);
  });
});
