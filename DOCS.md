<!-- target: src/content/docs/docs/libraries/js/live-preview/index.mdx (imports) -->

Add `Badge` to the Starlight import at the top of the page:

```mdx
import { Badge, LinkCard } from "@astrojs/starlight/components";
```

<!-- target: src/content/docs/docs/libraries/js/live-preview/index.mdx#api (export table: add this row after `morphStoryblokDom`) -->

| Export                                                | Description                                                          |
| ----------------------------------------------------- | -------------------------------------------------------------------- |
| [`captureServerAttributes`](#captureserverattributes) | Records the attributes of the server render for `morphStoryblokDom`. |

<!-- target: src/content/docs/docs/libraries/js/live-preview/index.mdx#options-2 (the `morphStoryblokDom()` options table: add this row after `preserveElementAttributes`) -->

| Key                     | Description                                                                                                                                       | Type      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| `mergeClientAttributes` | Keeps attribute changes made in the browser since the last server render. Defaults to `false`. Takes precedence over `preserveElementAttributes`. | `boolean` |

<!-- target: src/content/docs/docs/libraries/js/live-preview/index.mdx#server-rendered-setup (in the `preview-handler.ts` example, replace the `morph` option) -->

```ts
    // keep attributes changed in the browser, such as an open <details>
    morph: { mergeClientAttributes: true },
```

<!-- target: src/content/docs/docs/libraries/js/live-preview/index.mdx#options-1 (the `createLivePreviewHandler()` options table: add this row after `morph`) -->

| Key                | Description                                                                      | Type                      |
| ------------------ | -------------------------------------------------------------------------------- | ------------------------- |
| `serverAttributes` | With `morph.mergeClientAttributes`, attributes recorded before page scripts ran. | `ServerAttributeSnapshot` |

<!-- target: src/content/docs/docs/libraries/js/live-preview/index.mdx#attribute-changes (new, after the `morphStoryblokDom()` options table, before its "Return value") -->

#### Attribute changes

_Updated in_ <Badge text="0.13.0" variant="note" />

With `mergeClientAttributes`, the function compares each element with its last server render:

- Attributes that a script or user changed, added, or removed in the browser keep their browser
  value, for example an open `<details>` element or a class that a carousel adds.
- Attributes that changed only in the server render take the new value, so attributes derived from
  fields, such as `class`, `src`, or `data-*`, update as the editor types.
- `class` merges per class name, and `style` merges per CSS property.
- When both the browser and the server render changed any other attribute, the browser value wins.
- An attribute removed in the browser stays removed, unless the server render changed it too.

After each update, the function records the new render as the server render. Before the first
update, it uses the attributes that `captureServerAttributes()` recorded. For an element without a
record, it assumes the element matches the server render, so the first update keeps none of its
browser changes. `createLivePreviewHandler()` records the page when you create it with
`morph.mergeClientAttributes`. When you call `morphStoryblokDom()` directly, call
`captureServerAttributes()` first.

To keep a whole element and its children unchanged, use `preserveStateAttribute` instead.

<!-- target: src/content/docs/docs/libraries/js/live-preview/index.mdx#captureserverattributes (new, after the `morphStoryblokDom()` section, before `loadStoryblokBridge()`) -->

### `captureServerAttributes()`

_Introduced in_ <Badge text="0.13.0" variant="success" />

Records the attributes of `root` and its descendants as the server render. `morphStoryblokDom()`
compares against this record with `mergeClientAttributes`.

```ts
function captureServerAttributes(root: Element, snapshot?: ServerAttributeSnapshot): void;
```

```ts
import { captureServerAttributes } from "@storyblok/live-preview";

captureServerAttributes(document.body);
```

Call `captureServerAttributes()` while the page still matches the server render, before client
scripts change it. The function treats attributes that scripts set before the call as part of the
server render, and the first update resets them.

To use attributes recorded earlier, for example by an inline script that runs before the page’s
scripts, pass a `snapshot`. A `WeakMap<Element, Map<string, string>>` works as a snapshot. The
function records elements that are missing from `snapshot` as they are now. Elements that already
have a record keep it.

<!-- target: src/content/docs/docs/libraries/js/live-preview/index.mdx#types (add this row after `DomMorphResult`) -->

| Type                      | Description                                                                          |
| ------------------------- | ------------------------------------------------------------------------------------ |
| `ServerAttributeSnapshot` | Attributes recorded per element for `captureServerAttributes()`: `{ get(element) }`. |

<!-- target: src/content/docs/docs/libraries/js/astro-sdk/index.mdx (imports) -->

Add `Badge` to the Starlight import at the top of the page:

```mdx
import { Aside, Badge, LinkCard } from "@astrojs/starlight/components";
```

<!-- target: src/content/docs/docs/libraries/js/astro-sdk/index.mdx#preserve-component-state (replace the section) -->

### Preserve component state

_Updated in_ <Badge text="11.0.2" variant="note" />

If the Visual Editor has a focused element, live preview morphs only that element and preserves its
interactive state (`value`, `checked`, …). To keep other parts of the UI during live preview
updates, regardless of focus, add the `data-preserve-state` attribute.

```html
<div data-preserve-state></div>
```

Attributes derived from fields, such as `class`, `src`, or `data-*`, update as you type. Live
preview keeps attribute changes made in the browser, such as an open `<details>` element or the
classes, inline styles, and ARIA attributes that a carousel, tab, or accordion script sets on load.
`class` merges per class name, and `style` per CSS property. When the browser and the server render
both change any other attribute, the browser value wins.

<!-- target: src/content/docs/docs/libraries/js/astro-sdk/index.mdx#scripts-that-run-on-load (new, after "Preserve component state") -->

### Scripts that run on load

_Updated in_ <Badge text="11.0.2" variant="note" />

To tell browser changes from the server render, `StoryblokPreview` renders an inline script that
records the attributes of every element before the page’s own scripts change them. The script runs
only in the Visual Editor. It records the elements before `StoryblokPreview` as they are when the
browser reaches it. For the elements after it, it records the value each attribute had before its
first change, whichever script makes the change, until live preview starts.

A classic script before `StoryblokPreview` that changes the DOM as the browser parses it changes
elements the record already includes, and the first update resets those changes. Render
`StoryblokPreview` at the start of `<body>` in the layout, so the record covers the whole page.

A Content Security Policy (CSP) without `'unsafe-inline'` in `script-src` blocks the inline script,
and Astro’s `security.csp` doesn’t add a hash for it. Live preview then records the page when it
starts, and the first update resets the attributes that scripts set on load.

<!-- target: src/content/docs/docs/libraries/js/astro-sdk/index.mdx#hydrated-islands (new, after "Scripts that run on load") -->

### Hydrated islands

_Updated in_ <Badge text="11.0.2" variant="note" />

A live preview update keeps the DOM of a hydrated island (an `<astro-island>` with a `client:*`
directive), which the island’s framework owns, unless the island’s component or slot content
changes:

- When only the props change, the island receives the new props and renders again in place, keeping
  its component state.
- When the island renders a different component or its slot content changes, the update replaces the
  island, which hydrates again and resets its state. Editing a block rendered in an island’s slot
  replaces the whole island. Attribute changes made in the browser inside a slot, such as an open
  `<details>` element, don’t count as changed slot content.
- Islands that an update removes or replaces receive `astro:unmount`.

A `<script>` in the slot content of a replaced island doesn’t run.
