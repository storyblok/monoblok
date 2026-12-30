import { describe, expect, expectTypeOf, it } from "vitest";
import { getImageSize, getRenderedSize, imageProps, imageUrl } from "../src";
import type { ImageOptions } from "../src";

const SRC = "https://a.storyblok.com/f/287488/1400x900/2fc896c892/image.jpg";
const ASSET = { filename: SRC, focus: "700x450:701x451" };

describe("imageUrl", () => {
  it("should always route through /m/ so the service negotiates WebP", () => {
    expect(imageUrl(SRC)).toBe(`${SRC}/m`);
  });

  it("should return an empty string for empty asset fields", () => {
    expect(imageUrl("")).toBe("");
    expect(imageUrl(null)).toBe("");
    expect(imageUrl({ filename: null })).toBe("");
    expect(imageUrl({ filename: "" })).toBe("");
  });

  it("should leave SVGs untouched", () => {
    const svg = "https://a.storyblok.com/f/1/x/abc/logo.svg";
    expect(imageUrl(svg, { width: 100 })).toBe(svg);
  });

  it("should resize and keep the aspect ratio with a 0 side", () => {
    expect(imageUrl(SRC, { width: 800 })).toBe(`${SRC}/m/800x0`);
    expect(imageUrl(SRC, { height: 600 })).toBe(`${SRC}/m/0x600`);
  });

  it("should round fractional sizes, which the service would 404 on", () => {
    expect(imageUrl(SRC, { width: 400.6, height: 0 })).toBe(`${SRC}/m/401x0`);
  });

  it("should apply the asset focus as the focal point", () => {
    expect(imageUrl(ASSET, { width: 400, height: 400 })).toBe(
      `${SRC}/m/400x400/filters:focal(700x450:701x451)`,
    );
  });

  it("should let focus be overridden or disabled", () => {
    expect(imageUrl(ASSET, { focus: false })).toBe(`${SRC}/m`);
    expect(imageUrl(ASSET, { focus: "1x1:2x2" })).toBe(`${SRC}/m/filters:focal(1x1:2x2)`);
  });

  it("should combine crop, contain, flip, and filters in a fixed order", () => {
    expect(
      imageUrl(ASSET, {
        crop: [100, 50, 900, 650],
        fit: "contain",
        width: 400,
        height: 300,
        flip: "both",
        format: "webp",
        quality: 80,
        grayscale: true,
        fill: "#FF0000",
        upscale: false,
      }),
    ).toBe(
      `${SRC}/m/100x50:900x650/fit-in/-400x-300/filters:format(webp):quality(80):grayscale():fill(FF0000):no_upscale()`,
    );
  });

  it("should produce the same URL regardless of option order", () => {
    expect(imageUrl(SRC, { quality: 80, format: "avif" })).toBe(
      imageUrl(SRC, { format: "avif", quality: 80 }),
    );
  });

  it("should use the original size for a flip without a resize", () => {
    expect(imageUrl(SRC, { flip: "x" })).toBe(`${SRC}/m/-1400x900`);
  });

  it("should pass raw filters through", () => {
    expect(imageUrl(SRC, { filters: { round_corner: "30,255,255,255,0", sharpen: true } })).toBe(
      `${SRC}/m/filters:round_corner(30,255,255,255,0):sharpen()`,
    );
  });

  it("should not throw on values outside the documented ranges", () => {
    expect(() => imageUrl(SRC, { quality: 150, blur: -1, width: -5 })).not.toThrow();
  });
});

describe("getImageSize / getRenderedSize", () => {
  it("should parse the original size from the URL", () => {
    expect(getImageSize(SRC)).toEqual({ width: 1400, height: 900 });
    expect(getImageSize("https://example.com/a.jpg")).toBeUndefined();
  });

  it("should resolve a 0 side from the aspect ratio", () => {
    expect(getRenderedSize(SRC, { width: 700 })).toEqual({ width: 700, height: 450 });
    expect(getRenderedSize(SRC, { height: 450 })).toEqual({ width: 700, height: 450 });
  });

  it("should account for crop and contain", () => {
    expect(getRenderedSize(SRC, { crop: [0, 0, 400, 200], width: 200 })).toEqual({
      width: 200,
      height: 100,
    });
    expect(getRenderedSize(SRC, { fit: "contain", width: 700, height: 700 })).toEqual({
      width: 700,
      height: 450,
    });
  });
});

describe("imageProps", () => {
  it("should return spreadable <img> attributes", () => {
    expect(imageProps(SRC, { width: 700 })).toEqual({
      src: `${SRC}/m/700x0`,
      width: 700,
      height: 450,
    });
  });

  it("should build a srcset that keeps the aspect ratio and transforms", () => {
    const props = imageProps(SRC, {
      width: 800,
      height: 400,
      format: "webp",
      widths: [400, 800],
      sizes: "100vw",
    });
    expect(props.srcset).toBe(
      `${SRC}/m/400x200/filters:format(webp) 400w, ${SRC}/m/800x400/filters:format(webp) 800w`,
    );
    expect(props.sizes).toBe("100vw");
  });

  it("should return only an empty src for an empty asset", () => {
    expect(imageProps({ filename: null }, { widths: [400] })).toEqual({ src: "" });
  });
});

describe("types", () => {
  it("should reject invalid literals at compile time", () => {
    // @ts-expect-error -- the service format name is "jpeg"
    const format: ImageOptions = { format: "jpg" };
    // @ts-expect-error -- rotate only accepts right angles
    const rotate: ImageOptions = { rotate: 45 };
    // @ts-expect-error -- focus must look like "x1xy1:x2xy2"
    const focus: ImageOptions = { focus: "center" };
    // @ts-expect-error -- fill must be a hex color or "transparent"
    const fill: ImageOptions = { fill: "red" };
    expect([format, rotate, focus, fill]).toHaveLength(4);
    expectTypeOf(imageProps(SRC)).toEqualTypeOf<ReturnType<typeof imageProps>>();
  });
});
