<!-- target: src/content/docs/docs/libraries/js/schema/index.mdx#defineblock -->

Add `Badge` to the page’s `@astrojs/starlight/components` import, and this row to the properties
table, after `display_name`:

| Property | Description                                                                                        |
| -------- | -------------------------------------------------------------------------------------------------- |
| `icon`   | Optional icon name, a `BlockIcon` or `LegacyBlockIcon`. Set `null` or an empty string for no icon. |

Add this text after the properties table:

_Introduced in_ <Badge text="1.1.0" variant="success" />

The package exports the accepted icon names as values and types:

- `BLOCK_ICONS` and `BlockIcon` contain the names that Storyblok’s icon picker offers for a block.
- `LEGACY_BLOCK_ICONS` and `LegacyBlockIcon` contain the older `block-*` names. Storyblok still
  displays these icons, but the icon picker no longer offers them.

TypeScript rejects an icon typed as `string`. Add `as const` to keep the literal type, or use the
exported types:

```ts
import { defineBlock } from "@storyblok/schema";
import type { BlockIcon, LegacyBlockIcon } from "@storyblok/schema";

const defaults = { icon: "tag" as const };

export const productBlock = defineBlock({ ...defaults, name: "product", fields: [] });

export function createBlock(name: string, icon: BlockIcon | LegacyBlockIcon) {
  return defineBlock({ name, icon, fields: [] });
}
```

An icon read from the API can be any string, so assert its type: `icon: block.icon as BlockIcon`.

If TypeScript rejects an icon that the icon picker offers, update `@storyblok/schema` to the latest
version.
