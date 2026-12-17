---
title: "@storyblok/vue"
description:
  "@storyblok/vue renders Storyblok content in Vue with globally registered components, and connects
  pages to the Visual Editor for live preview."
---

# @storyblok/vue

[@storyblok/vue](https://github.com/storyblok/monoblok/tree/main/packages/vue) renders Storyblok
content in Vue. It renders each Storyblok block with the globally registered Vue component of the
same name, and connects pages to the
[Visual Editor](https://www.storyblok.com/docs/concepts/visual-editor) for live preview.

The app creates a
[@storyblok/api-client](https://www.storyblok.com/docs/libraries/js/content-delivery-api-client)
instance with `createApiClient()`, which `@storyblok/vue` re-exports, and passes it to the plugin.
`useStoryblok()` fetches a story with that client and keeps it up to date in the Visual Editor.

## Requirements

- **Vue** version 3.4 or later
- **Evergreen web browser** (for example, Chrome, Firefox, Safari, or Edge)

The package is ESM-only and doesn’t ship a CommonJS build.

## Installation

Add the package to a project by running this command in the terminal:

```bash
npm install @storyblok/vue
```

The package includes `@storyblok/api-client` and re-exports `createApiClient()`, `ClientError`, and
the `ContentApiClient` and `ContentApiClientConfig` types.

## Usage

Set up the API client and the plugin, create the block components, and render a story.

### Configuration

Create an API client with `createApiClient()` and the space’s access token, pass it to the
`StoryblokVue` plugin, and register a Vue component for each Storyblok block:

```ts
// src/storyblok.ts
import { createApiClient } from "@storyblok/vue";

export const storyblok = createApiClient({
  accessToken: "YOUR_ACCESS_TOKEN",
  region: "eu",
  inlineRelations: true,
  inlineLinks: true,
});
```

`inlineRelations` and `inlineLinks` replace the UUIDs of resolved relations and links in the content
with the stories, as live updates do. Both options default to `false`. Learn more in
[Relations and links](#relations-and-links).

```ts
// src/main.ts
import { createApp } from "vue";
import { StoryblokVue } from "@storyblok/vue";
import App from "./App.vue";
import Feature from "./components/Feature.vue";
import Page from "./components/Page.vue";
import { storyblok } from "./storyblok";

const app = createApp(App);

app.use(StoryblokVue, { client: storyblok });

app.component("Page", Page);
app.component("Feature", Feature);

app.mount("#app");
```

Learn how to retrieve an access token in the
[access tokens concept](https://www.storyblok.com/docs/concepts/access-tokens). Specify the `region`
parameter unless you created the space in the EU.

### Components

Create a Vue component for each registered block. Each component receives a `block` prop with the
block’s content. Add the `v-editable` directive to the root element to make the block selectable in
the Visual Editor:

```vue
<!-- src/components/Feature.vue -->
<script setup lang="ts">
import type { StoryblokBlockData } from "@storyblok/vue";

defineProps<{ block: StoryblokBlockData }>();
</script>

<template>
  <div v-editable="block">
    <h2>{{ block.headline }}</h2>
  </div>
</template>
```

Render nested blocks with the `StoryblokBlock` component. Type the fields a component reads, or
generate the types with the Storyblok CLI (learn more in [TypeScript](#typescript)):

```vue
<!-- src/components/Page.vue -->
<script setup lang="ts">
import type { StoryblokBlockData } from "@storyblok/vue";

defineProps<{ block: StoryblokBlockData & { body?: StoryblokBlockData[] } }>();
</script>

<template>
  <main v-editable="block">
    <StoryblokBlock v-for="child in block.body" :key="child._uid" :block="child" />
  </main>
</template>
```

### Fetching and rendering

Fetch a story with `useStoryblok()` and render its content with `StoryblokBlock`:

```vue
<!-- src/pages/Home.vue -->
<script setup lang="ts">
import { useStoryblok } from "@storyblok/vue";

const story = await useStoryblok("home", { version: "draft" });
</script>

<template>
  <StoryblokBlock :block="story.content" />
</template>
```

`useStoryblok()` is asynchronous, so render the page inside a `<Suspense>` component:

```vue
<!-- src/App.vue -->
<template>
  <Suspense>
    <RouterView />
  </Suspense>
</template>
```

In the Visual Editor, `useStoryblok()` updates `story` as the editor types. Learn more in
[Live preview](#live-preview).

## API

`@storyblok/vue` exports the following plugin, components, directive, and functions from the package
root.

| Export                                          | Description                                                                      |
| ----------------------------------------------- | -------------------------------------------------------------------------------- |
| [`StoryblokVue`](#storyblokvue)                 | Vue plugin that registers the components and directive, and provides the client. |
| [`useStoryblok`](#usestoryblok)                 | Fetches a story and keeps it up to date in the Visual Editor.                    |
| [`useStoryblokClient`](#usestoryblokclient)     | Returns the API client passed to the plugin.                                     |
| [`useStoryblokBridge`](#usestoryblokbridge)     | Calls a function with each update the Visual Editor sends for a story.           |
| [`StoryblokBlock`](#storyblokblock)             | Renders a block with the component registered for its type.                      |
| [`v-editable`](#v-editable)                     | Makes a block selectable in the Visual Editor.                                   |
| [`StoryblokRichText`](#storyblokrichtext)       | Renders a rich text field.                                                       |
| [`useStoryblokRichText`](#usestoryblokrichtext) | Returns a function that renders rich text fields.                                |
| [`storyblokEditable`](#storyblokeditable)       | Returns the attributes that make a block selectable in the Visual Editor.        |
| [`editableField`](#editablefield)               | Returns the attribute that makes a field selectable in the Visual Editor.        |

### `StoryblokVue`

Vue plugin that registers `StoryblokBlock`, `StoryblokRichText`, and the `v-editable` directive
globally, and provides the API client to `useStoryblokClient()` and `useStoryblok()`.

```ts
app.use(StoryblokVue, options);
```

```ts
import { StoryblokVue, createApiClient } from "@storyblok/vue";
import MyFallback from "./components/MyFallback.vue";

app.use(StoryblokVue, {
  client: createApiClient({
    accessToken: "YOUR_ACCESS_TOKEN",
    inlineRelations: true,
    inlineLinks: true,
  }),
  enableFallbackComponent: true,
  customFallbackComponent: "MyFallback",
});

app.component("MyFallback", MyFallback);
```

The plugin accepts the following options:

| Key                       | Description                                                                                                                                               | Type               |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| `client`                  | The API client that `useStoryblokClient()` returns and `useStoryblok()` fetches with, created with `createApiClient()`. Required for those two functions. | `ContentApiClient` |
| `bridge`                  | Connects pages to the Visual Editor. Set to `false` to turn off live preview. Defaults to `true`.                                                         | `boolean`          |
| `enableFallbackComponent` | Renders a fallback component for blocks with no registered component. Defaults to `false`.                                                                | `boolean`          |
| `customFallbackComponent` | Name of a globally registered component to render as the fallback instead of the default one. Requires `enableFallbackComponent`.                         | `string`           |

The plugin provides the client per app, so each app, and each server-rendered request, can use its
own client.

### `useStoryblok()`

Fetches the story at `slug` with the plugin’s client, and keeps it up to date while it’s edited in
the Visual Editor.

```ts
function useStoryblok(
  slug: string,
  query?: StoryblokStoryQuery,
  bridgeOptions?: LivePreviewOptions,
): Promise<ShallowRef<StoryblokStory>>;
```

```vue
<script setup lang="ts">
import { useStoryblok } from "@storyblok/vue";

const story = await useStoryblok("blog/my-article", {
  version: "draft",
  resolve_relations: "article.author,article.categories",
});
</script>

<template>
  <StoryblokBlock :block="story.content" />
</template>
```

`useStoryblok()` accepts the following parameters:

| Parameter       | Description                                                                                                                                                                                                                             | Type                  |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| `slug`          | The story’s full slug. Required.                                                                                                                                                                                                        | `string`              |
| `query`         | Content Delivery API parameters, such as `version`, `language`, `resolve_relations`, and `resolve_links`. Learn more in the [@storyblok/api-client reference](https://www.storyblok.com/docs/libraries/js/content-delivery-api-client). | `StoryblokStoryQuery` |
| `bridgeOptions` | Options for the Visual Editor connection. Learn more in the [@storyblok/preview-bridge reference](https://www.storyblok.com/docs/libraries/js/preview-bridge).                                                                          | `LivePreviewOptions`  |

Call `useStoryblok()` in a component’s `setup`, inside a `<Suspense>` component. It throws a
`ClientError` when the request fails, so a `<Suspense>` boundary or an error handler such as
`onErrorCaptured()` receives it. It also throws when the plugin has no `client`.

`resolve_relations` accepts a comma-separated string or an array of strings.

`useStoryblok()` passes `resolve_relations` and `resolve_links` on to the Visual Editor connection,
so live updates resolve the same relations and links as the first request. Use `bridgeOptions` only
when live updates must resolve something different.

`useStoryblok()` returns a [shallow ref](https://vuejs.org/api/reactivity-advanced.html#shallowref).
Assign a new story to `story.value` to update the page. Changes inside the content don’t trigger an
update.

### `useStoryblokClient()`

Returns the `@storyblok/api-client` instance passed to the plugin as `client`.

```ts
function useStoryblokClient(): StoryblokRegisteredClient;
```

```vue
<script setup lang="ts">
import { useStoryblokClient } from "@storyblok/vue";

const client = useStoryblokClient();
const { data } = await client.links.list();
</script>
```

Call `useStoryblokClient()` in a component’s `setup`. It throws when called anywhere else, or when
the plugin has no `client`. Outside a component, such as in a router guard, import the client
instance directly.

Use the client for requests `useStoryblok()` doesn’t cover, such as lists of stories, links, or
datasources. With a [registered client type](#typescript), `useStoryblokClient()` returns the
client’s exact type.

### `useStoryblokBridge()`

Calls `callback` with each update the Visual Editor sends while it edits the story with this `id`.
Saving or publishing the story reloads the page, unless every active subscription on the page sets
`options.onChange`.

```ts
function useStoryblokBridge<TStory extends Story = Story>(
  id: number,
  callback: (story: LivePreviewStory<TStory>) => void,
  options?: LivePreviewOptions,
): () => void;
```

Use `useStoryblokBridge()` for a story fetched with the client instead of `useStoryblok()`:

```vue
<script setup lang="ts">
import { onMounted, onUnmounted, shallowRef } from "vue";
import { useStoryblokBridge, useStoryblokClient } from "@storyblok/vue";
import type { StoryblokStory } from "@storyblok/vue";

const client = useStoryblokClient();
const { data } = await client.stories.get("home", {
  query: { version: "draft" },
  throwOnError: true,
});
const story = shallowRef(data.story);

let stop: (() => void) | undefined;
onMounted(() => {
  stop = useStoryblokBridge<StoryblokStory>(story.value.id, (edited) => {
    if (edited.content) {
      story.value = { ...story.value, content: edited.content };
    }
  });
});
onUnmounted(() => stop?.());
</script>

<template>
  <StoryblokBlock :block="story.content" />
</template>
```

`useStoryblokBridge()` connects to the Visual Editor only in the browser, and only when the Visual
Editor edits the story with this `id`. Otherwise, it does nothing. It returns a function that stops
the updates. Call that function in `onUnmounted()`.

The `TStory` type argument types the content of each update. Learn more in
[Live preview](#live-preview).

### `StoryblokBlock`

Renders a block with the globally registered component for its type, and passes the block to that
component as the `block` prop.

```vue
<StoryblokBlock :block="story.content" />
```

`StoryblokBlock` looks up the component by the block’s technical name, as is or converted to kebab
case, camel case, or Pascal case. For a block named `featured_posts`, it finds a component
registered as `featured_posts`, `featured-posts`, `featuredPosts`, or `FeaturedPosts`.

Without a registered component, `StoryblokBlock` renders nothing and logs an error that names the
component to register. With `enableFallbackComponent`, it renders the fallback component instead.

`StoryblokBlock` passes its other attributes and its slots on to the rendered component:

```vue
<StoryblokBlock :block="story.content" class="page" :locale="locale">
  <template #footer>
    <SiteFooter />
  </template>
</StoryblokBlock>
```

A component that declares a `blok` prop and no `block` prop, as version 11 block components do,
receives the block as `blok` instead. `StoryblokBlock` and `StoryblokRichText` therefore render
version 11 block components unchanged.

A template ref on `StoryblokBlock` exposes the rendered component’s instance as `value`.

### `v-editable`

Makes a block selectable in the Visual Editor. Bind it to the block on the block component’s root
element:

```vue
<template>
  <section v-editable="block">
    <h3>{{ block.name }}</h3>
  </section>
</template>
```

`v-editable` adds the `data-blok-c` and `data-blok-uid` attributes and the `storyblok__outline`
class when the block has a valid `_editable` value, for example inside the Visual Editor. Otherwise,
it adds nothing.

### `StoryblokRichText`

Renders a Storyblok rich text field.

```vue
<template>
  <StoryblokRichText :document="block.text" />
</template>
```

`StoryblokRichText` accepts the following props:

| Key             | Description                                                               | Type                                                |
| --------------- | ------------------------------------------------------------------------- | --------------------------------------------------- |
| `document`      | The rich text field to render.                                            | `StoryblokRichTextInput`                            |
| `components`    | Vue components for rich text nodes and marks, keyed by node or mark name. | `StoryblokVueRichTextComponentMap`                  |
| `optimizeImage` | Image optimization for image nodes.                                       | `boolean \| Partial<StoryblokRichTextImageOptions>` |
| `data`          | Custom data passed to every custom component as `context.data`.           | `unknown`                                           |

`StoryblokRichText` renders embedded blocks with `StoryblokBlock`, so they use the globally
registered components. For the supported nodes and marks, refer to the
[@storyblok/richtext reference](https://www.storyblok.com/docs/libraries/js/rich-text).

#### Custom components

Type a custom component’s props with `StoryblokVueRichTextProps`, indexed by the node or mark name.
Marks receive their rendered content through `<slot />`:

```vue
<!-- src/components/CustomLink.vue -->
<script setup lang="ts">
import type { StoryblokVueRichTextProps } from "@storyblok/vue";

const props = defineProps<StoryblokVueRichTextProps["link"]>();
</script>

<template>
  <a :href="props.attrs?.href ?? ''" :target="props.attrs?.target ?? '_self'">
    <slot />
  </a>
</template>
```

Nodes also receive their rendered children through `<slot />`:

```vue
<!-- src/components/CustomHeading.vue -->
<script setup lang="ts">
import type { StoryblokVueRichTextProps } from "@storyblok/vue";

const props = defineProps<StoryblokVueRichTextProps["heading"]>();
</script>

<template>
  <component :is="`h${props.attrs?.level ?? 1}`" class="custom-heading">
    <slot />
  </component>
</template>
```

To render a node’s children yourself, pass `content` and `context` to `StoryblokRichText`. For
example, a table component that splits header rows from body rows with `splitTableRows()`:

```vue
<!-- src/components/CustomTable.vue -->
<script setup lang="ts">
import { computed } from "vue";
import { splitTableRows, StoryblokRichText } from "@storyblok/vue";
import type { StoryblokVueRichTextProps } from "@storyblok/vue";

const props = defineProps<StoryblokVueRichTextProps["table"]>();
const rows = computed(() => splitTableRows(props.content));
</script>

<template>
  <table class="custom-table">
    <thead v-if="rows.headerRows.length > 0">
      <StoryblokRichText :document="rows.headerRows" v-bind="props.context" />
    </thead>
    <tbody>
      <StoryblokRichText :document="rows.bodyRows" v-bind="props.context" />
    </tbody>
  </table>
</template>
```

Pass the components to `StoryblokRichText`:

```vue
<script setup lang="ts">
import type { StoryblokVueRichTextComponentMap } from "@storyblok/vue";
import CustomHeading from "./CustomHeading.vue";
import CustomLink from "./CustomLink.vue";
import CustomTable from "./CustomTable.vue";

const components: StoryblokVueRichTextComponentMap = {
  heading: CustomHeading,
  link: CustomLink,
  table: CustomTable,
};
</script>

<template>
  <StoryblokRichText :document="block.text" :components="components" />
</template>
```

### `useStoryblokRichText()`

Returns a function that renders a rich text field to Vue virtual nodes. Use it to configure the
components and image optimization once, and render more than one rich text field with them.

```ts
function useStoryblokRichText(
  options: StoryblokVueRichTextRenderContext,
): (document: StoryblokRichTextInput) => VNode | VNode[] | null;
```

```vue
<script setup lang="ts">
import { useStoryblokRichText } from "@storyblok/vue";
import type { StoryblokBlockData, StoryblokRichTextInput } from "@storyblok/vue";
import CustomLink from "./CustomLink.vue";

defineProps<{ block: StoryblokBlockData & { text?: StoryblokRichTextInput } }>();

const render = useStoryblokRichText({ components: { link: CustomLink }, optimizeImage: true });
</script>

<template>
  <component :is="() => render(block.text)" />
</template>
```

`useStoryblokRichText()` accepts the `components` and `optimizeImage` options of
`StoryblokRichText`.

### `storyblokEditable()`

Returns the attributes that make a block selectable in the Visual Editor. `v-editable` uses it. Use
`storyblokEditable()` where a directive doesn’t fit, for example in a render function:

```ts
function storyblokEditable(block?: { _editable?: string }): Record<string, string>;
```

```ts
import { h } from "vue";
import { storyblokEditable } from "@storyblok/vue";

const render = () => h("section", storyblokEditable(block), block.title);
```

`storyblokEditable()` returns `{}` when the block has no valid `_editable` value, for example
outside the Visual Editor.

### `editableField()`

Returns the attribute that makes a single field selectable in the Visual Editor.

```ts
function editableField(field: string): EditableFieldAttributes | Record<string, never>;
```

```vue
<h1 v-bind="editableField('headline')">{{ block.headline }}</h1>
```

`editableField()` returns `{}` for an empty field name.

## Live preview

`useStoryblok()` and `useStoryblokBridge()` connect a page to the Visual Editor. As the editor
types, the Visual Editor sends the edited story, and the page renders its content. Saving or
publishing the story reloads the page.

- The connection loads the
  [Preview Bridge](https://www.storyblok.com/docs/libraries/js/preview-bridge) on the first call,
  and only when the Visual Editor edits that story.
- To fetch the data again instead of reloading the page, pass an `onChange` function in
  `bridgeOptions`. The page still reloads if any other active subscription on the page has no
  `onChange`.
- To turn off live preview, set the plugin’s `bridge` option to `false`. The setting applies to
  every app on the page, and the plugin installed last decides it.

### Relations and links

Live updates contain resolved relations and links as story objects inside the content. To make the
first request return the same shape, create the client with `inlineRelations` and `inlineLinks` when
a page uses `resolve_relations` or `resolve_links`:

```ts
export const storyblok = createApiClient({
  accessToken: "YOUR_ACCESS_TOKEN",
  inlineRelations: true,
  inlineLinks: true,
});
```

Without them, the first render receives UUIDs, while live updates receive stories.

### Typed updates

`useStoryblok()` types live updates the same way as the fetched story. The Visual Editor doesn’t
guarantee that its updates match the Content Delivery API’s shape:

- Without `inlineRelations` or `inlineLinks`, the types describe relations as UUIDs and links
  without their story, but live updates contain story objects. Create the client with both options
  when a page resolves relations or links, as [Relations and links](#relations-and-links) shows.
- A block that the editor added recently can miss fields that the published content has. Handle
  missing fields in block components, even when the types mark them as present.

## TypeScript

Register the client’s type to type `useStoryblokClient()` and `useStoryblok()` by the client’s
schema and options. Declare the `client` property of the `Register` interface in the file that
creates the client:

```ts
// src/storyblok.ts
import { createApiClient } from "@storyblok/vue";
import type { Schema } from "./schema";

export const storyblok = createApiClient({
  accessToken: "YOUR_ACCESS_TOKEN",
  inlineRelations: true,
  inlineLinks: true,
}).withTypes<Schema>();

declare module "@storyblok/vue" {
  interface Register {
    client: typeof storyblok;
  }
}
```

The registered client type changes the following types:

- `useStoryblokClient()` returns the client’s exact type, including its schema and its
  `inlineLinks`, `inlineRelations`, and `throwOnError` options.
- `useStoryblok()` returns the same story type as `client.stories.get()` for the same query,
  including its `resolve_relations` and `resolve_links` values.
- The plugin’s `client` option accepts only a client of the registered type.

Without a registered type, both functions use a client without a schema. Each content field is then
typed as a union of every field type, not as `any`, so code such as `story.content.body.map()` needs
a schema or a type check first.

Generate the `Schema` type and the types for block components with the
[Storyblok CLI](https://www.storyblok.com/docs/tooling/cli/types/generate#types-for-the-new-sdk-architecture),
or define them with
[@storyblok/schema](https://github.com/storyblok/monoblok/tree/main/packages/schema). Type a block
component’s `block` prop with the generated `Block` type:

```vue
<script setup lang="ts">
import type { Block } from "../storyblok-schema";

defineProps<{ block: Block<"teaser"> }>();
</script>

<template>
  <article v-editable="block">{{ block.headline }}</article>
</template>
```

## Deprecated

Version 12 keeps the following version 11 names, and the next major version removes them.
`StoryblokComponent` logs a deprecation warning, and code editors mark the types as deprecated:

| Deprecated                          | Replacement                     |
| ----------------------------------- | ------------------------------- |
| `<StoryblokComponent :blok="…" />`  | `<StoryblokBlock :block="…" />` |
| The `blok` prop of block components | The `block` prop                |
| `SbBlokData`                        | `StoryblokBlockData`            |
| `SbBlokKeyDataTypes`                | `StoryblokBlockDataValue`       |
| `SbVueSDKOptions`                   | `StoryblokVueOptions`           |

`StoryblokComponent` and `StoryblokBlock` pass the block as `blok` to a component that declares only
a `blok` prop, and as `block` to every other component. To migrate a block component, rename its
`blok` prop to `block`, and replace `StoryblokComponent` with `StoryblokBlock` where the component
renders nested blocks. Migrate the block components one at a time, in any order.

## Types

`@storyblok/vue` exports the following types.

| Type                                 | Description                                                                                       |
| ------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `Register`                           | Interface to declare the client’s type on. Learn more in [TypeScript](#typescript).               |
| `StoryblokRegisteredClient`          | The registered client’s type, or `StoryblokApiClient` without one.                                |
| `StoryblokApiClient`                 | Any `@storyblok/api-client` instance.                                                             |
| `StoryblokStory<TRelations, TLinks>` | The story the registered client returns for these `resolve_relations` and `resolve_links` values. |
| `StoryblokStoryQuery`                | The `query` parameter of `useStoryblok()`.                                                        |
| `StoryblokResolveLinks`              | The `resolve_links` values `useStoryblok()` accepts.                                              |
| `StoryblokBlockData`                 | A block’s content: its fields plus `component`, `_uid`, and `_editable`.                          |
| `StoryblokBlockDataValue`            | The value of a field in `StoryblokBlockData`.                                                     |
| `StoryblokVueOptions`                | Options of the `StoryblokVue` plugin.                                                             |
| `StoryblokVueRichTextComponentMap`   | Map of rich text node and mark names to custom components.                                        |
| `StoryblokVueRichTextProps`          | Props of custom rich text components, indexed by node or mark name.                               |
| `StoryblokVueRichTextRenderContext`  | The `context` prop of a custom rich text component.                                               |
| `StoryblokVueRichTextComponentProps` | Props of `StoryblokRichText`.                                                                     |
| `LivePreviewStory`                   | A story the Visual Editor sends, re-exported from `@storyblok/live-preview`.                      |
| `LivePreviewOptions`                 | Options of the Visual Editor connection, re-exported from `@storyblok/live-preview`.              |
| `BridgeParams`                       | Preview Bridge options, re-exported from `@storyblok/live-preview`.                               |

`@storyblok/vue` also re-exports the rich text functions and types of `@storyblok/richtext`, such as
`renderRichText()`, `splitTableRows()`, and `buildStoryblokImage()`.

## Further resources

- [@storyblok/api-client Package Reference](https://www.storyblok.com/docs/libraries/js/content-delivery-api-client)—Learn
  how to fetch content from the Content Delivery API in the @storyblok/api-client reference.
- [@storyblok/richtext Package Reference](https://www.storyblok.com/docs/libraries/js/rich-text)—Find
  the supported rich text nodes and marks in the @storyblok/richtext reference.
- [@storyblok/live-preview Package Reference](https://www.storyblok.com/docs/libraries/js/live-preview)—Learn
  how live preview works in the @storyblok/live-preview reference.
- [Repository playground](https://github.com/storyblok/monoblok/tree/main/packages/vue/playground)—Explore
  more examples in the Vue playground.
- [Space Blueprint: Vue](https://github.com/storyblok/blueprint-core-vue)—Start a new project with
  the core space blueprint for Vue.
