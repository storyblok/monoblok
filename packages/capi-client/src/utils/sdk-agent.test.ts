import { afterEach, describe, expect, it, vi } from "vitest";
import { version } from "../../package.json";
import { createApiClient } from "../client";

const SDK_AGENT = Symbol.for("@storyblok/sdk");
const EDITOR_SEARCH = "?_storyblok=1&_storyblok_c=page&_storyblok_tk[space_id]=2";

const setup = (headers?: Record<string, string>) => {
  const sent: (string | null)[][] = [];
  const client = createApiClient({
    accessToken: "token",
    cache: false,
    headers,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      sent.push([request.headers.get("SB-Agent"), request.headers.get("SB-Agent-Version")]);
      return Response.json({ story: { id: 1, content: {} }, cv: 1 });
    },
  });
  return { client, sent };
};

const stubPage = (search: string, { inIframe }: { inIframe: boolean }) => {
  const page: { parent?: unknown } = {};
  page.parent = inIframe ? {} : page;
  vi.stubGlobal("window", page);
  vi.stubGlobal("location", { search });
};

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(globalThis, SDK_AGENT);
});

describe("SB-Agent", () => {
  it("should send the client's own name on a server without an SDK", async () => {
    const { client, sent } = setup();
    await client.stories.get("home");
    expect(sent).toEqual([["SB-API-CLIENT", version]]);
  });

  it("should send the name of an SDK that registers after the client was created", async () => {
    const { client, sent } = setup();
    Reflect.set(globalThis, SDK_AGENT, { name: "SB-REACT", version: "1.2.3" });
    await client.stories.get("home");
    expect(sent).toEqual([["SB-REACT", "1.2.3"]]);
  });

  it("should keep an SB-Agent header set by the app", async () => {
    const { client, sent } = setup({ "sb-agent": "my-app" });
    await client.stories.get("home");
    expect(sent).toEqual([["my-app", null]]);
  });

  it.each([
    ["a page", "", false],
    ["a page opened from a copied preview link", EDITOR_SEARCH, false],
    ["a page in another site's iframe", "", true],
  ])("should send nothing from %s", async (_name, search, inIframe) => {
    stubPage(search, { inIframe });
    const { client, sent } = setup();
    await client.stories.get("home");
    expect(sent).toEqual([[null, null]]);
  });

  it("should send nothing from a web worker", async () => {
    vi.stubGlobal("location", { search: "" });
    const { client, sent } = setup();
    await client.stories.get("home");
    expect(sent).toEqual([[null, null]]);
  });

  it("should send the name in the Visual Editor, also after the URL has changed", async () => {
    stubPage(EDITOR_SEARCH, { inIframe: true });
    const { client, sent } = setup();
    vi.stubGlobal("location", { search: "" });
    await client.stories.get("home");
    expect(sent).toEqual([["SB-API-CLIENT", version]]);
  });
});
