/**
 * Storyblok Image Service helpers, designed for JavaScript first.
 *
 * - Plain, tree-shakeable functions. No classes, no builder chain.
 * - One flat options object, which serializes to JSON and works well as component props.
 * - Never throws at render time. The Image Service ignores unknown or out-of-range filters, so the
 *   only hard rule enforced here is integer dimensions (a fractional size returns a 404).
 *
 * @see https://www.storyblok.com/docs/api/image-service
 */

/** The subset of a Storyblok asset field this package reads. `AssetFieldValue` satisfies it. */
export type StoryblokAsset = { filename: string | null; focus?: string | null };

/** A Storyblok asset URL or asset field. Empty values produce an empty `src`. */
export type ImageSource = string | StoryblokAsset | null | undefined;

export type ImageFormat = "webp" | "avif" | "jpeg" | "png" | "gif";

/** Focal point in the asset `focus` format, e.g. `"600x400:601x401"`. */
export type FocalPoint = `${number}x${number}:${number}x${number}`;

export type ImageOptions = {
  /** Target width in pixels. Omit or `0` to keep the aspect ratio based on `height`. */
  width?: number;
  /** Target height in pixels. Omit or `0` to keep the aspect ratio based on `width`. */
  height?: number;
  /** `cover` (default) crops to the box around the focal point. `contain` fits inside it. */
  fit?: "cover" | "contain";
  /** Crop rectangle in source pixels: `[left, top, right, bottom]`. Applied before resizing. */
  crop?: readonly [left: number, top: number, right: number, bottom: number];
  flip?: "x" | "y" | "both";
  /** Focal point for `cover` crops. Defaults to the asset's `focus`. `false` turns it off. */
  focus?: FocalPoint | false;
  /**
   * Output format. Omit it to let the service negotiate WebP from the browser's `Accept` header.
   * AVIF is only served when requested explicitly.
   */
  format?: ImageFormat;
  /** 0–100. */
  quality?: number;
  /** 0–150. */
  blur?: number;
  /** -100–100. */
  brightness?: number;
  grayscale?: boolean;
  rotate?: 90 | 180 | 270;
  /** Background for `contain` and transparent areas: `transparent` or a hex color. */
  fill?: "transparent" | `#${string}`;
  /** Set to `false` to never scale beyond the original size. */
  upscale?: boolean;
  /**
   * Escape hatch for filters without a dedicated option, e.g. `{ round_corner: "30,255,255,255,0" }`.
   * `true` renders as `name()`.
   */
  filters?: Readonly<Record<string, string | number | true>>;
};

export type ImageSize = { width: number; height: number };

const SIZE_IN_URL = /\/(\d+)x(\d+)\//;

const int = (value: number | undefined): number => (value && value > 0 ? Math.round(value) : 0);

function normalize(source: ImageSource): { src: string; focus?: string } {
  if (!source) return { src: "" };
  if (typeof source === "string") return { src: source };
  return { src: source.filename ?? "", focus: source.focus || undefined };
}

/** Reads the original size from a Storyblok asset URL, e.g. `…/1400x900/…`. */
export function getImageSize(source: ImageSource): ImageSize | undefined {
  const match = SIZE_IN_URL.exec(normalize(source).src);
  return match ? { width: Number(match[1]), height: Number(match[2]) } : undefined;
}

/**
 * Builds an Image Service URL. Always routes through `/m/`, so the service optimizes and
 * negotiates WebP even without options.
 *
 * @example
 * imageUrl(blok.image, { width: 800, format: "avif", quality: 70 });
 */
export function imageUrl(source: ImageSource, options: ImageOptions = {}): string {
  const { src, focus } = normalize(source);
  // SVGs are not processed by the Image Service.
  if (!src || /\.svg$/i.test(src)) return src;

  const { crop, flip, fit } = options;
  let width = int(options.width);
  let height = int(options.height);
  if (flip && !width && !height) {
    // "-0" is not a valid size, so a bare flip needs the original dimensions.
    ({ width, height } = getImageSize(src) ?? { width, height });
  }

  const filters: string[] = [];
  const add = (name: string, value: string | number | true | undefined | false) => {
    if (value !== undefined && value !== false)
      filters.push(`${name}(${value === true ? "" : value})`);
  };
  const focal = options.focus === false ? undefined : (options.focus ?? focus);
  if (fit !== "contain") add("focal", focal);
  add("format", options.format);
  add("quality", options.quality);
  add("blur", options.blur);
  add("brightness", options.brightness);
  add("grayscale", options.grayscale);
  add("rotate", options.rotate);
  add("fill", options.fill?.replace("#", ""));
  add("no_upscale", options.upscale === false);
  for (const [name, value] of Object.entries(options.filters ?? {})) add(name, value);

  const fx = flip === "x" || flip === "both" ? "-" : "";
  const fy = flip === "y" || flip === "both" ? "-" : "";
  const parts = [src, "m"];
  if (crop) {
    const [left, top, right, bottom] = crop.map(int);
    parts.push(`${left}x${top}:${right}x${bottom}`);
  }
  if (fit === "contain") parts.push("fit-in");
  if (width || height || flip) parts.push(`${fx}${width}x${fy}${height}`);
  if (filters.length) parts.push(`filters:${filters.join(":")}`);
  return parts.join("/");
}

/**
 * The rendered size after transforms, with a `0` side resolved from the aspect ratio. Use it for
 * `width` and `height` attributes to prevent layout shift.
 */
export function getRenderedSize(
  source: ImageSource,
  options: Pick<ImageOptions, "width" | "height" | "fit" | "crop"> = {},
): ImageSize | undefined {
  const original = getImageSize(source);
  const { crop, fit } = options;
  const base = crop ? { width: crop[2] - crop[0], height: crop[3] - crop[1] } : original;
  if (!base || !base.width || !base.height) return undefined;
  const width = int(options.width);
  const height = int(options.height);
  if (!width && !height) return base;
  if (width && height) {
    if (fit !== "contain") return { width, height };
    const scale = Math.min(width / base.width, height / base.height);
    return { width: Math.round(base.width * scale), height: Math.round(base.height * scale) };
  }
  const ratio = base.width / base.height;
  return width
    ? { width, height: Math.round(width / ratio) }
    : { width: Math.round(height * ratio), height };
}

export type ImageProps = {
  src: string;
  srcset?: string;
  sizes?: string;
  width?: number;
  height?: number;
};

export type ImagePropsOptions = ImageOptions & {
  /** Candidate widths for `srcset`. The aspect ratio of `width` × `height` is kept. */
  widths?: readonly number[];
  /** The `sizes` attribute. Only used together with `widths`. */
  sizes?: string;
};

/**
 * Returns attributes to spread onto an `<img>` in any framework.
 *
 * @example
 * // React / Preact / Solid
 * <img {...imageProps(blok.image, { width: 800, widths: [400, 800, 1600], sizes: "100vw" })} alt="" />
 * // Vue
 * <img v-bind="imageProps(blok.image, { width: 800 })" alt="" />
 */
export function imageProps(source: ImageSource, options: ImagePropsOptions = {}): ImageProps {
  const { widths, sizes, ...rest } = options;
  const props: ImageProps = { src: imageUrl(source, rest), ...getRenderedSize(source, rest) };
  if (!props.src || !widths?.length) return props;

  const ratio = rest.width && rest.height ? rest.height / rest.width : 0;
  props.srcset = widths
    .map((w) => `${imageUrl(source, { ...rest, width: w, height: w * ratio })} ${int(w)}w`)
    .join(", ");
  if (sizes) props.sizes = sizes;
  return props;
}
