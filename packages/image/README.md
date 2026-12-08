# @storyblok/image (spike)

> Private spike (DX-817). An alternative to the PHP-style builder in DX-783. Not published.

Tree-shakeable helpers for the
[Storyblok Image Service](https://www.storyblok.com/docs/api/image-service). The package has three
functions and one options object.

```ts
import { imageProps, imageUrl } from "@storyblok/image";

// A URL string
imageUrl(blok.image, { width: 800, format: "avif", quality: 70 });

// Attributes to spread onto <img>, with srcset, sizes, and width/height to prevent layout shift
imageProps(blok.image, { width: 800, height: 450, widths: [400, 800, 1600], sizes: "100vw" });
```

```tsx
// React, Preact, Solid
<img {...imageProps(blok.image, { width: 800 })} alt={blok.image.alt ?? ""} />
```

```vue
<!-- Vue -->
<img v-bind="imageProps(blok.image, { width: 800 })" :alt="blok.image.alt" />
```

```ts
// Next.js: images.loaderFile
export default ({ src, width, quality }) => imageUrl(src, { width, quality });
```

## Behavior

- **Always `/m/`.** Even with no options, the URL routes through the Image Service. The service then
  serves WebP to browsers that accept it.
- **Focal point from the asset.** An asset field's `focus` is applied to `cover` crops. Pass
  `focus: false` to turn it off.
- **Never throws.** The service ignores unknown or out-of-range filters, so values are not checked
  at runtime. TypeScript catches invalid literals. Dimensions are rounded, because a fractional size
  returns a 404.
- **Escape hatch.** `filters: { round_corner: "…" }` passes any filter through without a release.
- **SVGs** are returned unchanged.
