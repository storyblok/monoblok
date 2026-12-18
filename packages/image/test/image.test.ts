import { describe, expect, it } from "vitest";
import { buildImageServiceUrl, storyblokImage } from "../src";

const SRC = "https://a.storyblok.com/f/287488/1400x900/2fc896c892/image.jpg";

describe("storyblokImage", () => {
  it("should return the source unchanged when no transform is applied", () => {
    expect(storyblokImage(SRC).toString()).toBe(SRC);
  });

  it("should build a resize URL", () => {
    expect(storyblokImage(SRC).resize(800, 600).toString()).toBe(`${SRC}/m/800x600`);
  });

  it("should combine crop, fit-in, flips, and sorted filters in Image Service order", () => {
    const url = storyblokImage(SRC)
      .crop(100, 50, 900, 650)
      .fitIn(400, 300)
      .flipX()
      .flipY()
      .quality(80)
      .format("webp")
      .fill("#FF0000")
      .grayscale()
      .toString();
    expect(url).toBe(
      `${SRC}/m/100x50:900x650/fit-in/-400x-300/filters:fill(FF0000):format(webp):grayscale():quality(80)`,
    );
  });

  it("should use the original dimensions when flipping without a resize", () => {
    expect(storyblokImage(SRC).flipX().toString()).toBe(`${SRC}/m/-1400x900`);
  });

  it("should be immutable", () => {
    const original = storyblokImage(SRC);
    const resized = original.resize(800);
    expect(original.toString()).toBe(SRC);
    expect(resized.toString()).toBe(`${SRC}/m/800x0`);
  });

  it("should apply the focal point from an asset field value", () => {
    const url = storyblokImage({ filename: SRC, focus: "719x153:720x154" }).resize(400, 400);
    expect(url.toString()).toBe(`${SRC}/m/400x400/filters:focal(719x153:720x154)`);
  });

  it("should return an empty string for an empty asset field", () => {
    expect(storyblokImage({ filename: "" }).resize(400).toString()).toBe("");
    expect(storyblokImage({ filename: null }).resize(400).toString()).toBe("");
  });

  it("should format blur and rounded corners like the PHP image service", () => {
    expect(storyblokImage(SRC).blur(10, 5).roundedCorners(20, { ellipsis: 10 }).toString()).toBe(
      `${SRC}/m/filters:blur(10,5):round_corner(20|10,255,255,255,0)`,
    );
  });

  it.each([
    ["quality", () => storyblokImage(SRC).quality(101)],
    ["brightness", () => storyblokImage(SRC).brightness(-101)],
    ["blur sigma without radius", () => storyblokImage(SRC).blur(0, 5)],
    ["empty resize", () => storyblokImage(SRC).resize(0, 0)],
    ["fill", () => storyblokImage(SRC).fill("red")],
    ["focal point", () => storyblokImage(SRC).focalPoint("10x10")],
  ])("should reject an invalid %s", (_name, build) => {
    expect(build).toThrow();
  });

  describe("dimensions", () => {
    it("should parse the original dimensions from the URL", () => {
      expect(storyblokImage(SRC).originalDimensions).toEqual({ width: 1400, height: 900 });
    });

    it("should resolve a 0 side from the aspect ratio", () => {
      const image = storyblokImage(SRC).resize(700);
      expect([image.width, image.height]).toEqual([700, 450]);
    });

    it("should resolve fit-in dimensions", () => {
      const image = storyblokImage(SRC).fitIn(700, 700);
      expect([image.width, image.height]).toEqual([700, 450]);
    });

    it("should use the crop box as the base", () => {
      const image = storyblokImage(SRC).crop(0, 0, 400, 400).resize(200);
      expect([image.width, image.height]).toEqual([200, 200]);
    });

    it("should be undefined when the URL carries no dimensions", () => {
      expect(storyblokImage("https://example.com/image.jpg").width).toBeUndefined();
    });
  });

  describe("srcset", () => {
    it("should keep transforms and the aspect ratio for each width", () => {
      expect(storyblokImage(SRC).resize(800, 600).format("webp").srcset([400, 800])).toBe(
        `${SRC}/m/400x300/filters:format(webp) 400w, ${SRC}/m/800x600/filters:format(webp) 800w`,
      );
    });
  });
});

describe("buildImageServiceUrl", () => {
  it("should build a URL from a plain operations object", () => {
    expect(
      buildImageServiceUrl(SRC, {
        width: 600,
        filters: { noUpscale: true, roundCorner: { radius: 8, transparent: true } },
      }),
    ).toBe(`${SRC}/m/600x0/filters:no_upscale():round_corner(8,255,255,255,1)`);
  });

  it("should validate against the generated constraints", () => {
    expect(() => buildImageServiceUrl(SRC, { filters: { quality: 101 } })).toThrow(
      "filters.quality must be an integer between 0 and 100",
    );
  });
});
