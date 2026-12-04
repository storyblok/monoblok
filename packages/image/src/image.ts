import type {
  ImageServiceAngle,
  ImageServiceFilters,
  ImageServiceFormat,
  ImageServiceOperations,
} from "./types";
import type { Dimensions } from "./url";
import {
  buildImageServiceUrl,
  parseDimensions,
  resolveDimensions,
  validateOperations,
} from "./url";

/**
 * The subset of a Storyblok asset field value this package reads. An `AssetFieldValue` from
 * `@storyblok/schema` satisfies it.
 */
export type StoryblokImageAsset = {
  filename: string | null;
  focus?: string | null;
};

export type StoryblokImageSource = string | StoryblokImageAsset;

/**
 * An immutable builder for Storyblok Image Service URLs. Every method returns a new instance and
 * validates its input against the Image Service limits.
 *
 * @see https://www.storyblok.com/docs/api/image-service
 */
export class StoryblokImage {
  readonly src: string;
  readonly operations: Readonly<ImageServiceOperations>;

  private constructor(src: string, operations: ImageServiceOperations) {
    validateOperations(operations);
    this.src = src;
    this.operations = operations;
  }

  /**
   * Creates an image from a Storyblok asset URL or asset field value. An asset's `focus` value is
   * applied as the focal point.
   */
  static from(
    source: StoryblokImageSource,
    operations: ImageServiceOperations = {},
  ): StoryblokImage {
    if (typeof source === "string") {
      return new StoryblokImage(source, operations);
    }
    const focal = source.focus || undefined;
    return new StoryblokImage(source.filename ?? "", {
      ...operations,
      filters: { focal, ...operations.filters },
    });
  }

  #with(patch: ImageServiceOperations): StoryblokImage {
    return new StoryblokImage(this.src, { ...this.operations, ...patch });
  }

  #filter(patch: ImageServiceFilters): StoryblokImage {
    return this.#with({ filters: { ...this.operations.filters, ...patch } });
  }

  /** Resizes the image. Pass `0` for one side to keep the aspect ratio. */
  resize(width: number, height = 0): StoryblokImage {
    return this.#with({ width, height, fitIn: false });
  }

  /** Fits the image within the given box, keeping the aspect ratio. Combine with `fill()`. */
  fitIn(width: number, height: number): StoryblokImage {
    return this.#with({ width, height, fitIn: true });
  }

  /** Crops the image to the rectangle from (left, top) to (right, bottom) in source pixels. */
  crop(left: number, top: number, right: number, bottom: number): StoryblokImage {
    return this.#with({ crop: { left, top, right, bottom } });
  }

  flipX(): StoryblokImage {
    return this.#with({ flipX: true });
  }

  flipY(): StoryblokImage {
    return this.#with({ flipY: true });
  }

  format(format: ImageServiceFormat): StoryblokImage {
    return this.#filter({ format });
  }

  quality(quality: number): StoryblokImage {
    return this.#filter({ quality });
  }

  blur(radius: number, sigma?: number): StoryblokImage {
    return this.#filter({ blur: { radius, sigma } });
  }

  brightness(brightness: number): StoryblokImage {
    return this.#filter({ brightness });
  }

  rotate(rotate: ImageServiceAngle): StoryblokImage {
    return this.#filter({ rotate });
  }

  grayscale(): StoryblokImage {
    return this.#filter({ grayscale: true });
  }

  noUpscale(): StoryblokImage {
    return this.#filter({ noUpscale: true });
  }

  /** Sets the background color used by `fitIn()` and rounded corners: `transparent` or hex. */
  fill(fill: string): StoryblokImage {
    return this.#filter({ fill });
  }

  /** Sets the focal point for smart cropping, in the asset `focus` format `x1xy1:x2xy2`. */
  focalPoint(focal: string): StoryblokImage {
    return this.#filter({ focal });
  }

  roundedCorners(
    radius: number,
    options: Omit<NonNullable<ImageServiceFilters["roundCorner"]>, "radius"> = {},
  ): StoryblokImage {
    return this.#filter({ roundCorner: { radius, ...options } });
  }

  /** The intrinsic dimensions of the source asset, parsed from its URL. */
  get originalDimensions(): Dimensions | undefined {
    return parseDimensions(this.src);
  }

  /**
   * The rendered width, with a `0` side resolved from the aspect ratio. Use it for the `width`
   * attribute to prevent layout shift. `undefined` when the URL carries no dimensions.
   */
  get width(): number | undefined {
    return resolveDimensions(this.src, this.operations)?.width;
  }

  /** The rendered height. See {@link StoryblokImage.width}. */
  get height(): number | undefined {
    return resolveDimensions(this.src, this.operations)?.height;
  }

  /** Builds a `srcset` string with one candidate per width, keeping this image's transforms. */
  srcset(widths: readonly number[]): string {
    const { width = 0, height = 0 } = this.operations;
    return widths
      .map((candidate) => {
        const candidateHeight =
          width > 0 && height > 0 ? Math.round((candidate * height) / width) : 0;
        return `${this.#with({ width: candidate, height: candidateHeight })} ${candidate}w`;
      })
      .join(", ");
  }

  /** Builds the Image Service URL. Returns the source unchanged when there is nothing to apply. */
  toString(): string {
    return buildImageServiceUrl(this.src, this.operations);
  }

  toJSON(): string {
    return this.toString();
  }
}

/**
 * Creates an immutable {@link StoryblokImage} builder.
 *
 * @example
 * ```ts
 * const hero = storyblokImage(blok.image).resize(1200).format("webp").quality(80);
 * `<img src="${hero}" srcset="${hero.srcset([640, 1200])}" width="${hero.width}" height="${hero.height}">`;
 * ```
 */
export function storyblokImage(
  source: StoryblokImageSource,
  operations?: ImageServiceOperations,
): StoryblokImage {
  return StoryblokImage.from(source, operations);
}
