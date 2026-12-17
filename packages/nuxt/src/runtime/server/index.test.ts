import { beforeEach, describe, expect, it, vi } from "vitest";

const mockConfig: any = {
  storyblok: {},
  public: { storyblok: {} },
};

vi.mock("#imports", () => ({
  useRuntimeConfig: () => mockConfig,
}));

vi.mock("@storyblok/vue", async (importOriginal) => {
  const original = await importOriginal<typeof import("@storyblok/vue")>();
  return { ...original, createApiClient: vi.fn(original.createApiClient) };
});

import { createApiClient } from "@storyblok/vue";
import { serverStoryblokClient } from "./index";

const createEvent = () => ({ context: {} as Record<string, unknown> }) as any;

describe("serverStoryblokClient", () => {
  beforeEach(() => {
    mockConfig.storyblok = {};
    mockConfig.public.storyblok = {};
    vi.mocked(createApiClient).mockClear();
  });

  it("should throw when the access token is missing", () => {
    mockConfig.storyblok = { accessToken: "", clientOptions: { accessToken: "" } };

    expect(() => serverStoryblokClient(createEvent())).toThrow(/access token is not configured/i);
  });

  it("should create an @storyblok/api-client instance and cache it on event.context", () => {
    mockConfig.storyblok = { clientOptions: { accessToken: "test-token" } };
    mockConfig.public.storyblok = { clientOptions: { accessToken: "", region: "us" } };
    const event = createEvent();

    const first = serverStoryblokClient(event);
    const second = serverStoryblokClient(event);

    expect(second).toBe(first);
    expect(typeof first.stories.get).toBe("function");
  });

  it("should create a separate client per request", () => {
    mockConfig.storyblok = { clientOptions: { accessToken: "test-token" } };

    expect(serverStoryblokClient(createEvent())).not.toBe(serverStoryblokClient(createEvent()));
  });

  it("should take the server-only token and the public clientOptions", () => {
    mockConfig.storyblok = { clientOptions: { accessToken: "test-token" } };
    mockConfig.public.storyblok = { clientOptions: { accessToken: "", region: "us" } };

    serverStoryblokClient(createEvent());

    expect(createApiClient).toHaveBeenCalledWith({
      accessToken: "test-token",
      region: "us",
      inlineRelations: true,
      inlineLinks: true,
    });
  });

  it("should still take the deprecated accessToken and apiOptions", () => {
    mockConfig.storyblok = { accessToken: "test-token", clientOptions: { accessToken: "" } };
    mockConfig.public.storyblok = {
      clientOptions: { accessToken: "" },
      apiOptions: { region: "us" },
    };

    serverStoryblokClient(createEvent());

    expect(createApiClient).toHaveBeenCalledWith({
      accessToken: "test-token",
      region: "us",
      inlineRelations: true,
      inlineLinks: true,
    });
  });
});
