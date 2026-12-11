export type ImageServiceFormat = "webp" | "jpeg" | "png" | "avif";

export type ImageServiceAngle = 0 | 90 | 180 | 270;

/** Filters appended as `filters:name(value):...`. */
export type ImageServiceFilters = {
  /** Radius and sigma, each 0–150. Sigma requires a radius. */
  blur?: { radius: number; sigma?: number };
  /** -100–100. */
  brightness?: number;
  /** Background color for fit-in and rounded corners: `transparent` or a hex color. */
  fill?: string;
  /** Focal point in the asset `focus` format `x1xy1:x2xy2`. */
  focal?: string;
  format?: ImageServiceFormat;
  grayscale?: boolean;
  /** Never scale the image beyond its original dimensions. */
  noUpscale?: boolean;
  /** 0–100. */
  quality?: number;
  rotate?: ImageServiceAngle;
  /** Color channels are 0–255 and default to white. */
  roundCorner?: {
    radius: number;
    ellipsis?: number;
    red?: number;
    green?: number;
    blue?: number;
    transparent?: boolean;
  };
};

/**
 * Transformations applied to a Storyblok image through the Image Service, encoded in the URL as
 * `{asset}/m/[{crop}/][fit-in/][-]{width}x[-]{height}/[filters:...]`.
 *
 * @see https://www.storyblok.com/docs/api/image-service
 */
export type ImageServiceOperations = {
  /** Target width in pixels. `0` keeps the aspect ratio based on `height`. */
  width?: number;
  /** Target height in pixels. `0` keeps the aspect ratio based on `width`. */
  height?: number;
  /** Fit the image within `width` and `height` instead of cropping to them. */
  fitIn?: boolean;
  flipX?: boolean;
  flipY?: boolean;
  /** Crop rectangle in source pixels, from the top-left to the bottom-right corner. */
  crop?: { left: number; top: number; right: number; bottom: number };
  filters?: ImageServiceFilters;
};
