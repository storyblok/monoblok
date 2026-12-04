import type { ImageServiceFilters, ImageServiceOperations } from "./types";

const DIMENSIONS_PATTERN = /\/(\d+)x(\d+)\//;
const FOCAL_PATTERN = /^(\d+)x(\d+):(\d+)x(\d+)$/;
const FILL_PATTERN = /^(transparent|#?([a-f0-9]{6}|[a-f0-9]{3}))$/i;
const FORMATS: readonly unknown[] = ["webp", "jpeg", "png", "avif"];
const ANGLES: readonly unknown[] = [0, 90, 180, 270];

export type Dimensions = { width: number; height: number };

/** Parses the intrinsic dimensions from a Storyblok asset URL, e.g. `/1400x900/`. */
export function parseDimensions(src: string): Dimensions | undefined {
  const match = DIMENSIONS_PATTERN.exec(src);
  return match ? { width: Number(match[1]), height: Number(match[2]) } : undefined;
}

function fail(message: string): never {
  throw new RangeError(`[StoryblokImage] ${message}`);
}

function assertInteger(name: string, value: number | undefined, min: number, max = Infinity): void {
  if (value !== undefined && (!Number.isInteger(value) || value < min || value > max)) {
    fail(`${name} must be an integer between ${min} and ${max}, got ${value}.`);
  }
}

/** Validates operations against the Image Service limits. Throws a `RangeError` on the first. */
export function validateOperations(operations: ImageServiceOperations): void {
  const { width, height, crop, filters = {} } = operations;
  assertInteger("width", width, 0);
  assertInteger("height", height, 0);
  if (width === 0 && height === 0 && !operations.fitIn) {
    fail("width and height cannot both be 0.");
  }
  if (crop) {
    for (const [side, value] of Object.entries(crop)) {
      assertInteger(`crop.${side}`, value, 0);
    }
    if (crop.right <= crop.left || crop.bottom <= crop.top) {
      fail("crop right/bottom must be greater than left/top.");
    }
  }

  const { blur, roundCorner: corner } = filters;
  if (blur) {
    assertInteger("filters.blur.radius", blur.radius, 0, 150);
    assertInteger("filters.blur.sigma", blur.sigma, 0, 150);
    if (blur.radius === 0 && (blur.sigma ?? 0) > 0) {
      fail("filters.blur.sigma cannot be set when the radius is 0.");
    }
  }
  assertInteger("filters.brightness", filters.brightness, -100, 100);
  assertInteger("filters.quality", filters.quality, 0, 100);
  if (filters.format !== undefined && !FORMATS.includes(filters.format)) {
    fail(`filters.format must be one of ${FORMATS.join(", ")}, got ${filters.format}.`);
  }
  if (filters.rotate !== undefined && !ANGLES.includes(filters.rotate)) {
    fail(`filters.rotate must be one of ${ANGLES.join(", ")}, got ${filters.rotate}.`);
  }
  if (filters.fill !== undefined && !FILL_PATTERN.test(filters.fill.trim())) {
    fail(`filters.fill must be "transparent" or a hex color, got "${filters.fill}".`);
  }
  if (filters.focal !== undefined) {
    const match = FOCAL_PATTERN.exec(filters.focal);
    if (!match) {
      fail(`filters.focal must be in the format "x1xy1:x2xy2", got "${filters.focal}".`);
    }
    const [x1, y1, x2, y2] = match.slice(1).map(Number);
    if (x2 < x1 || y2 < y1) {
      fail("filters.focal x2/y2 must be >= x1/y1.");
    }
  }
  if (corner) {
    assertInteger("filters.roundCorner.radius", corner.radius, 0);
    assertInteger("filters.roundCorner.ellipsis", corner.ellipsis, 0);
    for (const channel of ["red", "green", "blue"] as const) {
      assertInteger(`filters.roundCorner.${channel}`, corner[channel], 0, 255);
    }
  }
}

function flag(value: boolean | undefined): string | undefined {
  return value ? "" : undefined;
}

type FilterEntry = [token: string, value: string | undefined];

/**
 * Pairs each filter with its URL token and serialized value. Typed as a full record, so a filter
 * added to `ImageServiceFilters` fails to compile until it is handled here.
 */
function filterEntries(
  filters: ImageServiceFilters,
): Record<keyof ImageServiceFilters, FilterEntry> {
  const { blur, roundCorner: corner } = filters;
  return {
    blur: [
      "blur",
      blur && blur.radius > 0
        ? [blur.radius, ...(blur.sigma ? [blur.sigma] : [])].join(",")
        : undefined,
    ],
    brightness: ["brightness", filters.brightness?.toString()],
    fill: ["fill", filters.fill?.trim().replace(/^#/, "")],
    focal: ["focal", filters.focal],
    format: ["format", filters.format],
    grayscale: ["grayscale", flag(filters.grayscale)],
    noUpscale: ["no_upscale", flag(filters.noUpscale)],
    quality: ["quality", filters.quality?.toString()],
    rotate: ["rotate", filters.rotate?.toString()],
    roundCorner: [
      "round_corner",
      corner
        ? [
            corner.ellipsis === undefined ? corner.radius : `${corner.radius}|${corner.ellipsis}`,
            corner.red ?? 255,
            corner.green ?? 255,
            corner.blue ?? 255,
            corner.transparent ? 1 : 0,
          ].join(",")
        : undefined,
    ],
  };
}

function serializeFilters(filters: ImageServiceFilters = {}): string | undefined {
  const parts = Object.values(filterEntries(filters))
    .filter(([, value]) => value !== undefined)
    .map(([token, value]) => `${token}(${value})`)
    // Sorted by URL token so equal operations always produce the same, cacheable URL.
    .sort();
  return parts.length > 0 ? `filters:${parts.join(":")}` : undefined;
}

/**
 * Builds a Storyblok Image Service URL. Returns `src` unchanged when nothing is applied, and when
 * `src` is empty, which is how an empty asset field arrives.
 */
export function buildImageServiceUrl(src: string, operations: ImageServiceOperations = {}): string {
  validateOperations(operations);
  const { crop, fitIn, flipX, flipY } = operations;
  const original = parseDimensions(src);
  // A flip without a resize needs explicit dimensions, since "-0" is not a valid size.
  const width = operations.width ?? (flipX || flipY ? original?.width : undefined);
  const height = operations.height ?? (flipX || flipY ? original?.height : undefined);
  const hasSize = width !== undefined || height !== undefined || Boolean(flipX || flipY);
  const filters = serializeFilters(operations.filters);

  if (!src || (!hasSize && !crop && !filters)) {
    return src;
  }

  const segments = [src, "m"];
  if (crop) {
    segments.push(`${crop.left}x${crop.top}:${crop.right}x${crop.bottom}`);
  }
  if (hasSize) {
    if (fitIn) {
      segments.push("fit-in");
    }
    segments.push(`${flipX ? "-" : ""}${width ?? 0}x${flipY ? "-" : ""}${height ?? 0}`);
  }
  if (filters) {
    segments.push(filters);
  }
  return segments.join("/");
}

/**
 * Resolves the rendered dimensions, with a `0` side worked out from the aspect ratio. Use them for
 * the `width` and `height` attributes to prevent layout shift.
 */
export function resolveDimensions(
  src: string,
  operations: ImageServiceOperations = {},
): Dimensions | undefined {
  const original = parseDimensions(src);
  if (!original) {
    return undefined;
  }
  const { crop, width = 0, height = 0, fitIn } = operations;
  const base = crop ? { width: crop.right - crop.left, height: crop.bottom - crop.top } : original;
  if (width === 0 && height === 0) {
    return base;
  }
  if (fitIn && width > 0 && height > 0) {
    const scale = Math.min(width / base.width, height / base.height);
    return { width: Math.round(base.width * scale), height: Math.round(base.height * scale) };
  }
  if (width > 0 && height > 0) {
    return { width, height };
  }
  const ratio = base.width / base.height;
  return width > 0
    ? { width, height: Math.round(width / ratio) }
    : { width: Math.round(height * ratio), height };
}
