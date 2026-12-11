import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BridgeParams } from "@storyblok/preview-bridge";

// ---- mocks ----

const constructorMock = vi.fn();

vi.mock("@storyblok/preview-bridge", () => {
  class MockStoryblokBridge {
    constructor(config?: BridgeParams) {
      constructorMock(config);
    }
  }

  return {
    default: MockStoryblokBridge,
  };
});

describe("loadStoryblokBridge", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();

    Object.defineProperty(window, "location", {
      value: {
        href: "http://localhost/?_storyblok=123&_storyblok_c=456&_storyblok_tk[space_id]=789",
        search: "?_storyblok=123&_storyblok_c=456&_storyblok_tk[space_id]=789",
      },
      writable: true,
    });
  });

  it("creates a bridge instance with the supplied config", async () => {
    const { loadStoryblokBridge } = await import("./load-storyblok-bridge");

    const config: BridgeParams = { resolveRelations: ["foo.bar"] };

    const bridge = await loadStoryblokBridge(config);

    expect(bridge).toBeDefined();
    expect(constructorMock).toHaveBeenCalledOnce();
    expect(constructorMock).toHaveBeenCalledWith(config);
  });

  it("creates a new instance on every call", async () => {
    const { loadStoryblokBridge } = await import("./load-storyblok-bridge");

    const first = await loadStoryblokBridge();
    const second = await loadStoryblokBridge();

    expect(first).not.toBe(second);
    expect(constructorMock).toHaveBeenCalledTimes(2);
  });

  it("accepts different configs on subsequent calls without throwing", async () => {
    const { loadStoryblokBridge } = await import("./load-storyblok-bridge");

    const configA: BridgeParams = { resolveRelations: ["foo.bar"] };
    const configB: BridgeParams = { resolveRelations: ["bar.foo"] };

    await expect(loadStoryblokBridge(configA)).resolves.toBeDefined();
    await expect(loadStoryblokBridge(configB)).resolves.toBeDefined();

    expect(constructorMock).toHaveBeenCalledTimes(2);
  });

  it("should not define the legacy window globals", async () => {
    const { loadStoryblokBridge } = await import("./load-storyblok-bridge");

    await loadStoryblokBridge();

    expect("StoryblokBridge" in window).toBe(false);
    expect("storyblokRegisterEvent" in window).toBe(false);
  });

  it("throws when called in a server-side environment", async () => {
    const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");

    Object.defineProperty(globalThis, "window", {
      value: undefined,
      writable: true,
      configurable: true,
    });

    try {
      const { loadStoryblokBridge } = await import("./load-storyblok-bridge");
      await expect(loadStoryblokBridge()).rejects.toThrow(
        "Cannot load Storyblok bridge: window is undefined",
      );
    } finally {
      if (windowDescriptor) {
        Object.defineProperty(globalThis, "window", windowDescriptor);
      }
    }
  });

  it("propagates import errors", async () => {
    vi.doMock("@storyblok/preview-bridge", () => {
      throw new Error("import failed");
    });

    const { loadStoryblokBridge: failingLoader } = await import("./load-storyblok-bridge");

    await expect(failingLoader()).rejects.toThrow();
  });
});
