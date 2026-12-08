import { beforeEach, describe, expect, it, vi } from "vitest";

const mockConfig: any = {
  storyblok: {},
  public: { storyblok: {} },
};

vi.mock("#imports", () => ({
  useRuntimeConfig: () => mockConfig,
}));

import { serverStoryblokClient } from "./index";

const createEvent = () => ({ context: {} as Record<string, unknown> }) as any;

describe("serverStoryblokClient", () => {
  beforeEach(() => {
    mockConfig.storyblok = {};
    mockConfig.public.storyblok = {};
  });

  it("should throw when the access token is missing", () => {
    mockConfig.storyblok = { accessToken: "" };

    expect(() => serverStoryblokClient(createEvent())).toThrow(/access token is not configured/i);
  });

  it("should create an @storyblok/api-client instance and cache it on event.context", () => {
    mockConfig.storyblok = { accessToken: "test-token" };
    mockConfig.public.storyblok = { apiOptions: { region: "us" } };
    const event = createEvent();

    const first = serverStoryblokClient(event);
    const second = serverStoryblokClient(event);

    expect(second).toBe(first);
    expect(typeof first.stories.get).toBe("function");
  });

  it("should create a separate client per request", () => {
    mockConfig.storyblok = { accessToken: "test-token" };

    expect(serverStoryblokClient(createEvent())).not.toBe(serverStoryblokClient(createEvent()));
  });
});
