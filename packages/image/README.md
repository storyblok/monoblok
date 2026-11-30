# @storyblok/image

> Prototype. Not published.

Framework-agnostic, immutable builder for
[Storyblok Image Service](https://www.storyblok.com/docs/api/image-service) URLs. Mirrors the API of
[`storyblok/php-image-service`](https://github.com/storyblok/php-image-service).

```ts
import { storyblokImage } from "@storyblok/image";

const hero = storyblokImage(blok.image).resize(1200).format("webp").quality(80);

hero.toString(); // https://a.storyblok.com/f/.../hero.jpg/m/1200x0/filters:focal(...):format(webp):quality(80)
hero.width; // 1200
hero.height; // 771, resolved from the asset's aspect ratio
hero.srcset([640, 1200]);
```

A plain operations object works too, which suits framework components that take props:

```ts
import { buildImageServiceUrl } from "@storyblok/image";

buildImageServiceUrl(src, { width: 600, filters: { format: "webp", noUpscale: true } });
```
