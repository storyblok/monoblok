import { beforeEach, describe, expect, it, vi } from "vitest";

const mockConfig: any = { public: { storyblok: {} } };

const { createApiClient, storyblokVueMarker } = vi.hoisted(() => ({
  createApiClient: vi.fn((config: unknown) => ({ config })),
  storyblokVueMarker: Symbol("StoryblokVue"),
}));

vi.mock("#app", () => ({
  defineNuxtPlugin: (setup: (ctx: { vueApp: { use: (...args: unknown[]) => void } }) => void) =>
    setup,
  useRuntimeConfig: () => mockConfig,
}));

vi.mock("@storyblok/vue", () => ({
  createApiClient,
  StoryblokVue: storyblokVueMarker,
}));

import plugin from "./plugin";

const install = () => {
  const use = vi.fn();
  (plugin as any)({ vueApp: { use } });
  expect(use).toHaveBeenCalledTimes(1);
  const [target, options] = use.mock.calls[0]!;
  expect(target).toBe(storyblokVueMarker);
  return options;
};

describe("storyblok nuxt plugin", () => {
  beforeEach(() => {
    mockConfig.public.storyblok = {};
    createApiClient.mockClear();
  });

  it("creates a client from clientOptions when enableServerClient is false", () => {
    mockConfig.public.storyblok = {
      clientOptions: { accessToken: "token", region: "us", inlineRelations: false },
      enableServerClient: false,
    };

    const options = install();

    expect(createApiClient).toHaveBeenCalledWith({
      accessToken: "token",
      region: "us",
      inlineRelations: false,
      inlineLinks: true,
    });
    expect(options.client).toBe(createApiClient.mock.results[0]!.value);
  });

  it("still creates a client from the deprecated accessToken and apiOptions", () => {
    mockConfig.public.storyblok = {
      accessToken: "token",
      clientOptions: { accessToken: "" },
      apiOptions: { region: "us", timeout: 10 },
    };

    install();

    expect(createApiClient).toHaveBeenCalledWith({
      accessToken: "token",
      region: "us",
      inlineRelations: true,
      inlineLinks: true,
    });
  });

  it("passes no client without an access token", () => {
    mockConfig.public.storyblok = { clientOptions: { accessToken: "" } };

    const options = install();

    expect(createApiClient).not.toHaveBeenCalled();
    expect(options.client).toBeUndefined();
  });

  it("passes no client when enableServerClient is true", () => {
    mockConfig.public.storyblok = { enableServerClient: true, clientOptions: { accessToken: "" } };

    const options = install();

    expect(createApiClient).not.toHaveBeenCalled();
    expect(options.client).toBeUndefined();
  });

  it("passes only the options StoryblokVue accepts", () => {
    mockConfig.public.storyblok = {
      clientOptions: { accessToken: "token" },
      bridge: false,
      componentsDir: "~/storyblok",
      enableFallbackComponent: true,
      customFallbackComponent: "MyFallback",
    };

    const options = install();

    expect(Object.keys(options).sort()).toEqual([
      "bridge",
      "client",
      "customFallbackComponent",
      "enableFallbackComponent",
    ]);
    expect(options).toMatchObject({
      bridge: false,
      enableFallbackComponent: true,
      customFallbackComponent: "MyFallback",
    });
  });

  it("does not mutate or replace the runtime config object (regression: no JSON clone)", () => {
    const original = { clientOptions: { accessToken: "token", region: "eu" } };
    mockConfig.public.storyblok = original;

    install();

    expect(mockConfig.public.storyblok).toBe(original);
    expect(original).toEqual({ clientOptions: { accessToken: "token", region: "eu" } });
  });
});
