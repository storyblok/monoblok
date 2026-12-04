# Staged docs: `@storyblok/vue` 12 and `@storyblok/nuxt` 12

Docs-site content for PR #980, staged here until the docs platform PR exists. Delete this file once
that PR is open and linked.

Pages to create or move in `storyblok-docs-platform`:

- `src/content/docs/docs/libraries/js/vue-sdk/index.mdx` → move to `vue-sdk/v11.mdx`. Change its
  title to `@storyblok/vue (Version 11.x)`: the current page says 10.x but documents the 11.x rich
  text API. Then replace `index.mdx` with the first section below.
- `vue-sdk/migration-from-v11.mdx`: new page, second section below.
- `src/content/docs/docs/libraries/js/nuxt-sdk/index.mdx` → move to `nuxt-sdk/v11.mdx` and change
  its title to `@storyblok/nuxt (Version 11.x)`. Then replace `index.mdx` with the third section
  below.
- `nuxt-sdk/migration-from-v11.mdx`: new page, fourth section below.

No `src/config/navigation/libraries.ts` change: the navigation links only each SDK’s `index.mdx`,
and the React migration guide isn’t listed there either.

<!-- target: src/content/docs/docs/libraries/js/vue-sdk/index.mdx -->

````mdx
---
title: "@storyblok/vue (Version 12.x)"
description: "@storyblok/vue is Storyblok’s official SDK for Vue applications."
topic: libraries
---

import { Aside, LinkCard } from "@astrojs/starlight/components";

[@storyblok/vue](https://github.com/storyblok/monoblok/tree/main/packages/vue) is Storyblok’s
official SDK for Vue applications.

Version 12.x separates rendering from data fetching. Fetch content with
[`@storyblok/api-client`](/docs/libraries/js/content-delivery-api-client), and render it with the
block components registered through the `createStoryblok()` plugin. To upgrade from version 11.x,
follow the [migration guide](/docs/libraries/js/vue-sdk/migration-from-v11).

## Requirements

- **Vue** version 3.4 or later
- **Node.js** LTS (version 22.x recommended)
- **Evergreen web browser** (for example, Chrome, Firefox, Safari, or Edge)

## Installation

Add the SDK and the Storyblok API client to a project by running this command in the terminal:

```bash
npm install @storyblok/vue @storyblok/api-client
```

## Usage

How to configure the SDK, register components, and render stories.

### Configuration

Create an [`@storyblok/api-client`](/docs/libraries/js/content-delivery-api-client) instance with
the space’s [access token](/docs/concepts/access-tokens):

```js title="src/storyblok.js" wrap
import { createApiClient } from "@storyblok/api-client";

export const apiClient = createApiClient({
  accessToken: "YOUR_ACCESS_TOKEN",
  region: "eu",
});
```

<Aside type="caution">
  The `region` parameter is required for non-EU spaces. For details, refer to the
  [`@storyblok/api-client` reference](/docs/libraries/js/content-delivery-api-client#region).
</Aside>

Install the `createStoryblok()` plugin and register a Vue component for each block, keyed by the
block’s technical name:

```js title="src/main.js" wrap
import { createApp } from "vue";
import { createStoryblok } from "@storyblok/vue";
import App from "./App.vue";
import Page from "./components/Page.vue";
import Teaser from "./components/Teaser.vue";

createApp(App)
  .use(
    createStoryblok({
      components: {
        page: Page,
        teaser: Teaser,
      },
    }),
  )
  .mount("#app");
```

### Components

Create a Vue component for each block defined in Storyblok and registered in the configuration. Each
component receives a `block` prop that contains the block’s content. Add the `v-editable` directive
to the root element to make the block editable in the Visual Editor.

```vue title="src/components/Teaser.vue" wrap
<script setup>
defineProps({ block: Object });
</script>

<template>
  <div v-editable="block">
    <h2>{{ block.headline }}</h2>
  </div>
</template>
```

To render nested blocks, import `StoryblokBlock` from `@storyblok/vue`. `StoryblokBlock` renders
each block through the registered components.

```vue title="src/components/Page.vue" wrap
<script setup>
import { StoryblokBlock } from "@storyblok/vue";

defineProps({ block: Object });
</script>

<template>
  <main v-editable="block">
    <StoryblokBlock
      v-for="nestedBlock in block.body"
      :key="nestedBlock._uid"
      :block="nestedBlock"
    />
  </main>
</template>
```

### Fetching and rendering

Use the API client to fetch a story, pass the story to `useStoryblokState()` for live editing, and
render its content with `StoryblokBlock`. The following examples use a
[Vue Router](https://router.vuejs.org/) catch-all route, `{ path: "/:slug*", component: PageView }`,
and fetch the story that matches the URL:

```vue title="src/PageView.vue" wrap
<script setup>
import { useRoute } from "vue-router";
import { StoryblokBlock, useStoryblokState } from "@storyblok/vue";
import { apiClient } from "./storyblok.js";

const slug = useRoute().params.slug;
const { data, error } = await apiClient.stories.get(slug?.length ? slug.join("/") : "home", {
  query: { version: "draft" },
});
if (!data) throw error;

const story = useStoryblokState(data.story);
</script>

<template>
  <StoryblokBlock :block="story.content" />
</template>
```

A component with a top-level `await` in `<script setup>` renders only inside a
[`<Suspense>`](https://vuejs.org/guide/built-ins/suspense.html) boundary. Wrap the routed component
in `<Suspense>` and key it by the route path:

```vue title="src/App.vue" wrap
<template>
  <RouterView v-slot="{ Component, route }">
    <Suspense>
      <component :is="Component" :key="route.path" />
    </Suspense>
  </RouterView>
</template>
```

When only the slug changes, Vue Router reuses the page component, and its `setup` doesn’t run again.
The `key` creates a new page component for each path, so the page fetches the new story.

To render without `<Suspense>`, fetch the story in a watcher on the route path.
`useStoryblokState()` accepts a ref and follows each story the watcher fetches:

```vue title="src/PageView.vue" wrap
<script setup>
import { ref, watch } from "vue";
import { useRoute } from "vue-router";
import { StoryblokBlock, useStoryblokState } from "@storyblok/vue";
import { apiClient } from "./storyblok.js";

const route = useRoute();
const fetchedStory = ref();

watch(
  () => route.path,
  async (_path, _previousPath, onCleanup) => {
    // Ignore the response if the user navigates again before it arrives.
    let isCurrent = true;
    onCleanup(() => (isCurrent = false));

    const slug = route.params.slug;
    const { data, error } = await apiClient.stories.get(slug?.length ? slug.join("/") : "home", {
      query: { version: "draft" },
    });
    if (!isCurrent) return;
    if (!data) console.error(error);
    fetchedStory.value = data?.story;
  },
  { immediate: true },
);

const story = useStoryblokState(fetchedStory);
</script>

<template>
  <StoryblokBlock v-if="story" :block="story.content" />
</template>
```

This page component needs no `<Suspense>` and no `key`. It renders nothing until the first story
arrives.

## API

`@storyblok/vue` exports the following plugins, components, directives, and composables.

### `createStoryblok`

`createStoryblok()` returns a Vue plugin that registers the block components for the whole app and
the global `v-editable` directive.

```js wrap
import { createStoryblok } from "@storyblok/vue";

app.use(createStoryblok(OPTIONS));
```

`createStoryblok()` accepts the following options:

| Key          | Description                                                                                                                                     | Type                        |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `components` | An object that maps the technical names of Storyblok blocks to Vue components. Each component receives a `block` prop with the block’s content. | `Record<string, Component>` |
| `fallback`   | A component to render for blocks without a registered component. The fallback receives the same `block` prop.                                   | Vue component               |
| `warnings`   | Logs a warning when `StoryblokBlock` renders nothing. Set it to `false` to silence the warnings. Defaults to `true`.                            | `boolean`                   |

`StoryblokBlock` matches a block’s technical name against the keys of `components` in any spelling:
kebab-case, snake_case, camelCase, or PascalCase. For example, the key `EmojiRandomizer` renders an
`emoji_randomizer` or `emoji-randomizer` block. A key that equals the technical name takes
precedence, so the keys `teaser` and `Teaser` render the `teaser` and `Teaser` blocks. If a block
matches several keys only by spelling, `StoryblokBlock` renders the first of them and logs a
warning.

In TypeScript, every component in `components` and the `fallback` must accept the `block` prop. A
component can accept other props too: `StoryblokBlock` passes its other attributes on.

To load a component only when a block of its type renders, wrap the component in
[`defineAsyncComponent`](https://vuejs.org/guide/components/async.html):

```js wrap
import { defineAsyncComponent } from "vue";

createStoryblok({
  components: {
    page: Page,
    teaser: defineAsyncComponent(() => import("./components/Teaser.vue")),
  },
});
```

The plugin keeps the registered components on the app instance, so a server-rendered app can create
one app per request.

### `provideStoryblokBlocks`

`provideStoryblokBlocks()` registers block components for the calling component and its descendants,
on top of the components registered by `createStoryblok()`. The components passed to
`provideStoryblokBlocks()` take precedence, and its `fallback` replaces the inherited one. Call
`provideStoryblokBlocks()` in `setup`.

```vue wrap
<script setup>
import { provideStoryblokBlocks } from "@storyblok/vue";
import CompactTeaser from "./CompactTeaser.vue";

provideStoryblokBlocks({ components: { teaser: CompactTeaser } });
</script>
```

`provideStoryblokBlocks()` accepts the same options as `createStoryblok()`. Without `warnings`, it
keeps the setting of the registry above it.

### `StoryblokBlock`

`StoryblokBlock` is a Vue component that renders a single block with the component registered for
its type. Pass the block in the `block` prop:

```vue-html wrap
<StoryblokBlock :block="block" />
```

`StoryblokBlock` passes any other attributes and slots on to the block component.

`StoryblokBlock` logs a warning and renders nothing in the following cases:

- The `block` prop is `undefined`, for example, `story?.content` before the story loads.
- The block has no `component` field, for example, when it receives the story instead of
  `story.content`.
- The block type has no registered component, and the configuration has no `fallback`.
- No `createStoryblok()` plugin or `provideStoryblokBlocks()` call registers components above it.

Each warning prints once, in every environment. During server-side rendering, warnings appear in the
server log; after hydration, they also appear in the visitor’s browser console. To silence them, set
`warnings: false` in `createStoryblok()` or `provideStoryblokBlocks()`.

### `v-editable`

The `v-editable` directive makes an element editable in the Visual Editor. Pass the block to the
directive on the root element of a block component:

```vue-html wrap
<section v-editable="block">{{ block.title }}</section>
```

`createStoryblok()` registers `v-editable` globally, and the directive also sets the attributes
during server-side rendering. To use the directive without the plugin, import `vEditable` from
`@storyblok/vue` and use it in a `<script setup>` component.

### `storyblokEditable`

`storyblokEditable()` accepts a block and returns the HTML attributes that make an element editable
in the Visual Editor. Use it where a directive doesn’t fit, for example, on a component instead of
an element:

```vue-html wrap
<RouterLink v-bind="storyblokEditable(block)" :to="block.path">{{ block.title }}</RouterLink>
```

### `useStoryblokState`

`useStoryblokState()` accepts a story and returns a computed ref that follows the story and applies
changes from the Visual Editor.

```js wrap
const story = useStoryblokState(SOURCE, OPTIONS);
```

`SOURCE` is the fetched story, or a ref or getter that returns it. The source can be empty when
`useStoryblokState()` runs, for example, the `data` of `useAsyncData` before it resolves.

`useStoryblokState()` handles changes as follows:

- A change in the Visual Editor merges over the current story, so the story keeps every field of the
  source.
- `useStoryblokState()` applies only changes for the same story ID.
- A new source value with a different ID or different content replaces any change from the Visual
  Editor. A new source value with the same ID and equal content, for example, a refetch that returns
  the same story, keeps it.

`OPTIONS` accepts the [Storyblok Bridge options](/docs/libraries/js/preview-bridge) and the
following options:

| Key        | Description                                                                                                                                                       | Type       |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `onChange` | A function that runs when an editor saves or publishes the story in the Visual Editor. Without `onChange`, the page reloads. Use it to refetch the story instead. | `function` |
| `onError`  | A function that runs if the Storyblok Bridge fails to load. Without `onError`, the error is logged with `console.error`.                                          | `function` |

When fetching a story with the `resolve_relations` or `resolve_links` parameter, also pass the same
values as `resolveRelations` and `resolveLinks`, so the relations and links stay resolved after a
change in the Visual Editor:

```js wrap
const story = useStoryblokState(data.story, {
  resolveRelations: ["featured-articles.posts"],
});
```

Outside the Visual Editor and during server-side rendering, `useStoryblokState()` doesn’t load the
Storyblok Bridge.

<Aside type="caution">
  Call `useStoryblokState()` synchronously in `setup`. Inside a composable, call it before any `await`: Vue restores the component instance only after a
  top-level `await` in `<script setup>`. Without an instance, `useStoryblokState()` logs a warning and doesn’t apply changes from the Visual Editor.
</Aside>

### `useStoryblokEditorEvent`

`useStoryblokEditorEvent()` subscribes to changes in the Visual Editor and calls a function with the
updated story, without keeping the story in state. Use it to react to changes in a custom way, for
example, to update data held by another state manager.

```js wrap
import { useStoryblokEditorEvent } from "@storyblok/vue";

useStoryblokEditorEvent((story) => {
  // ...
}, OPTIONS);
```

`OPTIONS` accepts the same options as `useStoryblokState()`, plus `storyId`: a story ID, or a ref or
getter that returns it. With `storyId`, the function receives only changes for that story. Without
it, the function receives every story the Visual Editor sends.

`useStoryblokEditorEvent()` follows the same rule as `useStoryblokState()`: call it synchronously in
`setup`.

### `StoryblokRichText`

`StoryblokRichText` renders a rich text field from a Storyblok story.

```vue-html wrap
<StoryblokRichText :document="block.richtext_field" />
```

The component accepts the following optional props:

- `components` sets custom Vue components for supported rich text nodes and marks.
- `optimizeImage` sets [image optimization](/docs/api/image-service) options for image nodes.
- `data` shares custom data with all custom rich text components. Each component receives the data
  as `context.data`.

`StoryblokRichText` renders blocks embedded in the rich text field with `StoryblokBlock`, through
the components registered by `createStoryblok()`. To render embedded blocks differently, pass a
custom component for the `blok` node.

When using TypeScript, custom components are type-safe through the `StoryblokVueRichTextProps` type.
For example, `StoryblokVueRichTextProps["link"]` provides the attributes available for the `link`
mark, and `StoryblokVueRichTextProps["heading"]` provides heading-specific attributes such as
`level`.

Find the supported rich text nodes and marks, and the customization options, in the
[@storyblok/richtext reference](/docs/libraries/js/rich-text).

#### Custom components

To register custom components, use the `components` prop. The key must match a supported rich text
node or mark name.

```ts wrap
import { h } from "vue";
import type { StoryblokVueRichTextComponentMap } from "@storyblok/vue";
import CustomHeading from "./CustomHeading.vue";
import CustomLink from "./CustomLink.vue";

const components: StoryblokVueRichTextComponentMap = {
  heading: CustomHeading,
  link: CustomLink,
  paragraph: (_props, { slots }) => h("p", { class: "custom-paragraph" }, slots.default?.()),
};
```

Then pass the components to `StoryblokRichText`:

```vue-html wrap
<StoryblokRichText :document="block.richtext_field" :components="components" />
```

#### Example: custom link component (mark)

Marks receive their rendered child content through the default slot.

```vue title="src/components/CustomLink.vue" wrap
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

#### Example: custom table component (advanced node)

For advanced use cases, nodes can access `content` and `context` to render child nodes with
`StoryblokRichText`. To render semantic table nodes, use the `splitTableRows` utility from
`@storyblok/richtext` and create `<thead>` and `<tbody>` elements.

```vue title="src/components/CustomTable.vue" wrap
<script setup lang="ts">
import { computed } from "vue";
import { StoryblokRichText, type StoryblokVueRichTextProps } from "@storyblok/vue";
import { splitTableRows } from "@storyblok/richtext";

const props = defineProps<StoryblokVueRichTextProps["table"]>();

const rows = computed(() => splitTableRows(props.content));
</script>

<template>
  <table class="custom-table">
    <thead v-if="rows.headerRows.length">
      <StoryblokRichText :document="rows.headerRows" v-bind="props.context" />
    </thead>
    <tbody>
      <StoryblokRichText :document="rows.bodyRows" v-bind="props.context" />
    </tbody>
  </table>
</template>
```

Binding `context` passes the custom components, image options, and data of the parent on to the
nested rows.

### `createRichTextRenderer`

`createRichTextRenderer()` returns a function that renders a rich text document to Vue virtual
nodes. Use it to render rich text outside of a template.

```vue wrap
<script setup>
import { createRichTextRenderer } from "@storyblok/vue";

const props = defineProps({ block: Object });
const render = createRichTextRenderer({ optimizeImage: true });
const RichText = () => render(props.block.richtext_field);
</script>

<template>
  <RichText />
</template>
```

Create the component once in `setup`, as `RichText` above. An inline function such as
`:is="() => render(...)"` is a new component on every render, so Vue replaces the rendered rich text
each time, and embedded blocks lose their state. In the Visual Editor, that happens on every change.

`createRichTextRenderer()` accepts the `components`, `optimizeImage`, and `data` options of
`StoryblokRichText`. It isn’t a composable, so you can call it anywhere, for example, once in a
module. Like `StoryblokRichText`, it renders embedded blocks with `StoryblokBlock`, which uses the
components registered where the output renders.

### Live preview helpers

`@storyblok/vue` re-exports the following helpers from `@storyblok/live-preview`:

- `editableField(fieldName)` returns the attribute that marks a single field as editable in the
  Visual Editor.
- `isInEditor(url)` checks whether a URL is a Visual Editor preview URL.
- `loadStoryblokBridge()` loads the Storyblok Bridge script.
- `onStoryblokEditorEvent(callback, options)` subscribes to changes in the Visual Editor outside of
  a component and returns a function that unsubscribes.

### TypeScript

`@storyblok/vue` exports types for blocks and block components. Use `StoryblokBlockComponentProps`
to type the props of a block component:

```vue wrap
<script setup lang="ts">
import {
  StoryblokBlock,
  type StoryblokBlockComponentProps,
  type StoryblokBlockData,
} from "@storyblok/vue";

defineProps<StoryblokBlockComponentProps<{ body?: StoryblokBlockData[] }>>();
</script>

<template>
  <main v-editable="block">
    <StoryblokBlock
      v-for="nestedBlock in block.body"
      :key="nestedBlock._uid"
      :block="nestedBlock"
    />
  </main>
</template>
```

To accept extra props, intersect them with the block props, for example,
`defineProps<StoryblokBlockComponentProps<Fields> & { locale: string }>()`. Pass extra props to
`StoryblokBlock` as attributes: `StoryblokBlock` doesn’t type-check them.

`v-editable` is type-checked in templates, including with `strictTemplates` in `vue-tsc`.

`useStoryblokState()` accepts any story with a numeric `id` (the `StoryblokStateSource` type) and
returns a ref of the same type. To narrow `story.content` to the blocks of a project, use the
`withTypes()` method of the API client. Learn more in the
[`@storyblok/api-client` reference](/docs/libraries/js/content-delivery-api-client#typescript).

## Further resources

<LinkCard
  description="Learn how to upgrade an application from version 11.x in the migration guide."
  href="/docs/libraries/js/vue-sdk/migration-from-v11"
  title="Migrate to @storyblok/vue 12.x"
/>
<LinkCard
  description="Learn how to fetch content from the Content Delivery API in the @storyblok/api-client reference."
  href="/docs/libraries/js/content-delivery-api-client"
  title="@storyblok/api-client Package Reference"
/>
<LinkCard
  description="Find the supported rich text nodes, marks, and customization options in the @storyblok/richtext reference."
  href="/docs/libraries/js/rich-text"
  title="@storyblok/richtext Package Reference"
/>
<LinkCard
  description="Learn how live editing works in the Visual Editor concept."
  href="/docs/concepts/visual-editor"
  title="Visual Editor"
/>
<LinkCard
  description="Find additional examples in the repository playground."
  href="https://github.com/storyblok/monoblok/tree/main/packages/vue/playground"
  title="Repository Playground"
/>
<LinkCard
  description="Learn how to integrate Storyblok with Vue in the Vue guide."
  href="/docs/quickstarts/vue"
  title="Vue Guide"
/>
<LinkCard
  description="Kickstart a new Vue project with the core space blueprint."
  href="https://github.com/storyblok/blueprint-core-vue"
  title="Space Blueprint: Vue"
/>

## Previous versions

<LinkCard href="/docs/libraries/js/vue-sdk/v11" title="@storyblok/vue (Version 11.x)" />
<LinkCard href="/docs/libraries/js/vue-sdk/v9" title="@storyblok/vue (Version 9.x)" />
````

<!-- target: src/content/docs/docs/libraries/js/vue-sdk/migration-from-v11.mdx -->

````mdx
---
title: "Migrate to @storyblok/vue 12.x"
description: "Upgrade a Vue application from @storyblok/vue 11.x to 12.x."
topic: libraries
---

import { LinkCard, Steps, TabItem, Tabs } from "@astrojs/starlight/components";

`@storyblok/vue` 12.x is a redesign of the SDK. Version 12.x:

- Replaces the `StoryblokVue` plugin and globally registered components with the `createStoryblok()`
  plugin, which registers block components by technical name.
- Moves all data fetching to the framework-agnostic
  [`@storyblok/api-client`](/docs/libraries/js/content-delivery-api-client).
- Replaces `useStoryblok()` and `useStoryblokBridge()` with `useStoryblokState()`, which applies
  changes from the Visual Editor to a story the app fetched.

This guide explains how to update the initialization, data fetching, and block components of an app
that imports `@storyblok/vue`. To migrate a Nuxt app, follow the
[@storyblok/nuxt migration guide](/docs/libraries/js/nuxt-sdk/migration-from-v11).

## Requirements

- **Vue** version 3.4 or later
- **Node.js** LTS (version 22.x recommended)

## Migration steps

Follow these steps to migrate an application:

<Steps>

1. [Upgrade](#update-the-packages) `@storyblok/vue` and add `@storyblok/api-client`.
2. [Create one API client](#create-the-api-client) and move the `accessToken` and `apiOptions` of
   `StoryblokVue` to `createApiClient()`.
3. [Replace `app.use(StoryblokVue)`](#register-blocks) and the `app.component()` calls for block
   components with `app.use(createStoryblok({ components }))`.
4. [Rename `blok` to `block`](#update-block-components) in every block component, and replace
   `StoryblokComponent` with `StoryblokBlock`, imported from `@storyblok/vue`.
5. [Replace `useStoryblok()`, `useStoryblokApi()`, and `useStoryblokBridge()`](#fetch-and-render)
   with a fetch through the API client and `useStoryblokState()`.
6. [Import rich text utilities](#update-rich-text) from `@storyblok/richtext`.
7. [Update type imports](#update-types).

</Steps>

## Summary of changes

Version 12.x has no global API client and renders only registered block components. The following
tables list the APIs that version 12.x removes, adds, and changes.

### Removed

| Removed in version 12.x                                                                                             | Replacement                                                                                |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `StoryblokVue`, `apiPlugin`, `useStoryblokApi()`, `StoryblokClient`                                                 | `createStoryblok()`, and `createApiClient()` from `@storyblok/api-client`                  |
| `useStoryblok()`, `useStoryblokBridge()`                                                                            | A fetch through the API client, and `useStoryblokState()`                                  |
| `StoryblokComponent`                                                                                                | `StoryblokBlock`                                                                           |
| `useStoryblokRichText()`                                                                                            | `createRichTextRenderer()`, which takes the same options and can be called outside `setup` |
| The `enableFallbackComponent` and `customFallbackComponent` options                                                 | The `fallback` option of `createStoryblok()`                                               |
| The `@storyblok/vue/vue.css` stylesheet, which styled the built-in fallback component                               | Styles for the component passed as `fallback`                                              |
| The `storyblok__outline` class that `v-editable` added                                                              | Add the class in the block component if styles rely on it                                  |
| `renderRichText`, `buildStoryblokImage`, `splitTableRows`, and the other rich text utilities                        | The same utilities from `@storyblok/richtext`                                              |
| The `ISb*` types, `SbBlokData`, `SbSDKOptions`, `StoryblokBridgeConfigV2`, and the deprecated `Sb*` rich text types | The types listed in [Update types](#update-types)                                          |
| The CommonJS build (`require("@storyblok/vue")`)                                                                    | `import` from an ES module. Version 12.x ships ES modules only                             |

### Added

| Added in version 12.x              | Description                                                                                                             |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `createStoryblok()`                | A Vue plugin that registers block components by technical name, an optional `fallback`, and the `v-editable` directive. |
| `StoryblokBlock`                   | Renders a block with its registered component. Replaces `StoryblokComponent`.                                           |
| `provideStoryblokBlocks()`         | Registers or overrides block components for part of the component tree.                                                 |
| `useStoryblokState()`              | Returns a ref of a fetched story that applies changes from the Visual Editor.                                           |
| `useStoryblokEditorEvent()`        | Calls a function with every change from the Visual Editor, without keeping state.                                       |
| `storyblokEditable()`, `vEditable` | Return the editable attributes for `v-bind`, and the `v-editable` directive for use without the plugin.                 |
| `createRichTextRenderer()`         | Returns a function that renders rich text to Vue virtual nodes. Replaces `useStoryblokRichText()`.                      |
| `@storyblok/api-client`            | The recommended way to fetch stories. The Vue SDK no longer bundles an API client or depends on `@storyblok/js`.        |

### Changed

| Change                                                                        | What to update                                                                                                        |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| The block prop is `block` instead of `blok`                                   | Rename the prop in every block component.                                                                             |
| `StoryblokBlock` isn’t a global component                                     | Import `StoryblokBlock` from `@storyblok/vue` in every component that renders nested blocks.                          |
| Blocks render only components registered with `createStoryblok()`             | Register every block component in `components`. Components registered with `app.component()` no longer render blocks. |
| `StoryblokRichText` renders embedded blocks through the registered components | Remove custom `blok` components that only rendered `StoryblokComponent`.                                              |
| `StoryblokBlock` warns in production too                                      | Fix the cause of the warning, or set `warnings: false` in `createStoryblok()`.                                        |

## Update the packages

Upgrade `@storyblok/vue` and add `@storyblok/api-client` to the project:

```bash
npm install @storyblok/vue@latest @storyblok/api-client
```

## Create the API client

Replace `apiPlugin` and `useStoryblokApi()` with `@storyblok/api-client`. Create one client and
export it from a module:

```js title="src/storyblok.js" wrap
import { createApiClient } from "@storyblok/api-client";

export const apiClient = createApiClient({
  accessToken: "YOUR_ACCESS_TOKEN",
  region: "eu",
});
```

Move the options of `StoryblokVue` to `createApiClient()`:

| Version 11.x (`StoryblokVue`)                            | Version 12.x (`createApiClient()`)        |
| -------------------------------------------------------- | ----------------------------------------- |
| `accessToken`                                            | `accessToken`                             |
| `apiOptions.region`                                      | `region`                                  |
| `apiOptions.endpoint: "https://api-us.storyblok.com/v2"` | `baseUrl: "https://api-us.storyblok.com"` |

`baseUrl` takes only the origin, because the client adds the `/v2` path itself. Learn about the
other options in the
[`@storyblok/api-client` reference](/docs/libraries/js/content-delivery-api-client).

## Register blocks

`createStoryblok()` replaces `StoryblokVue` and the global registration of block components. Pass
every block component in `components`, keyed by the block’s technical name:

<Tabs>
  <TabItem label="Version 12.x">

```js title="src/main.js" wrap
import { createApp } from "vue";
import { createStoryblok } from "@storyblok/vue";
import App from "./App.vue";
import Page from "./components/Page.vue";
import Feature from "./components/Feature.vue";
import Fallback from "./components/Fallback.vue";

createApp(App)
  .use(
    createStoryblok({
      components: { page: Page, feature: Feature },
      fallback: Fallback,
    }),
  )
  .mount("#app");
```

  </TabItem>
  <TabItem label="Version 11.x">

```js title="src/main.js" wrap
import { createApp } from "vue";
import { StoryblokVue, apiPlugin } from "@storyblok/vue";
import App from "./App.vue";
import Page from "./components/Page.vue";
import Feature from "./components/Feature.vue";
import Fallback from "./components/Fallback.vue";

const app = createApp(App);

app.use(StoryblokVue, {
  accessToken: "YOUR_ACCESS_TOKEN",
  use: [apiPlugin],
  apiOptions: { region: "eu" },
  enableFallbackComponent: true,
  customFallbackComponent: "Fallback",
});

app.component("Page", Page);
app.component("Feature", Feature);
app.component("Fallback", Fallback);

app.mount("#app");
```

  </TabItem>
</Tabs>

The keys of `components` match block names in any spelling: kebab-case, snake_case, camelCase, or
PascalCase. A component registered as `Feature` in version 11.x keeps working under the key
`Feature` or `feature`.

## Update block components

Every registered component receives a `block` prop instead of `blok`. Rename the prop, keep
`v-editable` on the root element, and render nested blocks with `StoryblokBlock`:

<Tabs>
  <TabItem label="Version 12.x">

```vue title="src/components/Page.vue" wrap
<script setup>
import { StoryblokBlock } from "@storyblok/vue";

defineProps({ block: Object });
</script>

<template>
  <main v-editable="block">
    <StoryblokBlock
      v-for="nestedBlock in block.body"
      :key="nestedBlock._uid"
      :block="nestedBlock"
    />
  </main>
</template>
```

  </TabItem>
  <TabItem label="Version 11.x">

```vue title="src/components/Page.vue" wrap
<script setup>
defineProps({ blok: Object });
</script>

<template>
  <main v-editable="blok">
    <StoryblokComponent v-for="nestedBlok in blok.body" :key="nestedBlok._uid" :blok="nestedBlok" />
  </main>
</template>
```

  </TabItem>
</Tabs>

`StoryblokBlock` passes other attributes and slots on to the block component, as
`StoryblokComponent` did.

## Fetch and render

In version 11.x, `useStoryblok()` fetched the story and subscribed to the Storyblok Bridge. In
version 12.x, the app fetches the story with the API client, and `useStoryblokState()` applies
changes from the Visual Editor:

<Tabs>
  <TabItem label="Version 12.x">

```vue title="src/PageView.vue" wrap
<script setup>
import { StoryblokBlock, useStoryblokState } from "@storyblok/vue";
import { apiClient } from "./storyblok.js";

const { data, error } = await apiClient.stories.get("home", {
  query: { version: "draft", resolve_relations: "featured-articles.posts" },
});
if (!data) throw error;

const story = useStoryblokState(data.story, {
  resolveRelations: ["featured-articles.posts"],
});
</script>

<template>
  <StoryblokBlock :block="story.content" />
</template>
```

  </TabItem>
  <TabItem label="Version 11.x">

```vue title="src/PageView.vue" wrap
<script setup>
import { useStoryblok } from "@storyblok/vue";

const story = await useStoryblok(
  "home",
  { version: "draft", resolve_relations: "featured-articles.posts" },
  { resolveRelations: ["featured-articles.posts"] },
);
</script>

<template>
  <StoryblokComponent v-if="story" :blok="story.content" />
</template>
```

  </TabItem>
</Tabs>

`apiClient.stories.get()` takes the slug without the `cdn/stories/` prefix, and API parameters such
as `version` go in the `query` object. Unlike `useStoryblokApi().get()`, `apiClient.stories.get()`
doesn’t throw when a request fails. It returns `{ data, error }`, with `data` undefined on failure.

In version 11.x, `useStoryblok()` copied `resolve_relations` and `resolve_links` to the Storyblok
Bridge. In version 12.x, pass `resolveRelations` and `resolveLinks` to `useStoryblokState()`
yourself.

To replace a `useStoryblokBridge(storyId, callback)` call, use `useStoryblokState()` for the story,
or `useStoryblokEditorEvent(callback, { storyId })` to handle each change yourself.

## Update rich text

`StoryblokRichText` keeps its props. `useStoryblokRichText()` is now `createRichTextRenderer()`,
with the same options. Inside an app that installs `createStoryblok()`, both render embedded blocks
through the registered components.

Import rich text utilities from `@storyblok/richtext`:

<Tabs>
  <TabItem label="Version 12.x">

```js wrap
import { splitTableRows } from "@storyblok/richtext";
```

  </TabItem>
  <TabItem label="Version 11.x">

```js wrap
import { splitTableRows } from "@storyblok/vue";
```

  </TabItem>
</Tabs>

## Update types

For TypeScript projects, version 12.x replaces the following types:

| Version 11.x                                                         | Version 12.x                                                                              |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `SbBlokData`                                                         | `StoryblokBlockData`                                                                      |
| `ISbStoryData`                                                       | `Story` from `@storyblok/api-client`                                                      |
| `SbVueRichTextProps`                                                 | `StoryblokVueRichTextProps`                                                               |
| `SbVueRichTextComponentMap`                                          | `StoryblokVueRichTextComponentMap`                                                        |
| `SbVueRichTextRenderContext`                                         | `StoryblokVueRichTextRenderContext`                                                       |
| `SbRichTextDoc`, `SbRichTextNode`, and the other `SbRichText*` types | `StoryblokRichTextDoc`, `StoryblokRichTextNode`, and the other `StoryblokRichText*` types |

Version 12.x also introduces the following types:

- `StoryblokBlockComponentProps`: the props of a block component.
- `StoryblokEditableProps`: the attributes that `storyblokEditable()` returns.
- `StoryblokStateSource`: the story shape that `useStoryblokState()` accepts.

## Further resources

<LinkCard
  description="Find the scenarios in this guide in the repository playground."
  href="https://github.com/storyblok/monoblok/tree/main/packages/vue/playground"
  title="Repository Playground"
/>
<LinkCard
  description="Learn about every component, directive, and composable in the @storyblok/vue 12.x reference."
  href="/docs/libraries/js/vue-sdk"
  title="@storyblok/vue Package Reference"
/>
<LinkCard
  description="Learn how to fetch content from the Content Delivery API in the @storyblok/api-client reference."
  href="/docs/libraries/js/content-delivery-api-client"
  title="@storyblok/api-client Package Reference"
/>
````

<!-- target: src/content/docs/docs/libraries/js/nuxt-sdk/index.mdx -->

````mdx
---
title: "@storyblok/nuxt (Version 12.x)"
description: "@storyblok/nuxt is Storyblok’s official module for Nuxt applications."
topic: libraries
---

import { Aside, LinkCard } from "@astrojs/starlight/components";

[@storyblok/nuxt](https://github.com/storyblok/monoblok/tree/main/packages/nuxt) is Storyblok’s
official module for Nuxt applications. The module registers the block components of a project and
auto-imports the components and composables of [@storyblok/vue](/docs/libraries/js/vue-sdk).

Version 12.x separates rendering from data fetching. Fetch content with
[`@storyblok/api-client`](/docs/libraries/js/content-delivery-api-client) and `useAsyncData`, and
render it with `StoryblokBlock`. To upgrade from version 11.x, follow the
[migration guide](/docs/libraries/js/nuxt-sdk/migration-from-v11).

## Requirements

- **Nuxt** version 3.21 or later
- **Node.js** LTS (version 22.x recommended)
- **Evergreen web browser** (for example, Chrome, Firefox, Safari, or Edge)

## Installation

Add the module and the Storyblok API client to a project by running this command in the terminal:

```bash
npm install @storyblok/nuxt @storyblok/api-client
```

## Usage

How to configure the module, create components, and render stories.

<Aside type="note">
  The examples use the Nuxt 4 directory layout, which keeps application code in `app/`. Nuxt 3 uses
  the project root instead, so drop the `app/` prefix from the paths, for example,
  `storyblok/Teaser.vue` and `composables/useStoryblokClient.ts`.
</Aside>

### Configuration

Add the module to the Nuxt configuration, and store the space’s
[access token](/docs/concepts/access-tokens) in the runtime configuration:

```ts title="nuxt.config.ts" wrap
export default defineNuxtConfig({
  modules: ["@storyblok/nuxt"],
  runtimeConfig: {
    public: {
      storyblokAccessToken: "YOUR_ACCESS_TOKEN",
    },
  },
});
```

Nuxt overrides the token at runtime with the `NUXT_PUBLIC_STORYBLOK_ACCESS_TOKEN` environment
variable.

Create one API client for the app in a composable:

```ts title="app/composables/useStoryblokClient.ts" wrap
import { createApiClient } from "@storyblok/api-client";

let apiClient: ReturnType<typeof createApiClient> | undefined;

export const useStoryblokClient = () => {
  apiClient ??= createApiClient({
    accessToken: useRuntimeConfig().public.storyblokAccessToken,
    region: "eu",
  });
  return apiClient;
};
```

<Aside type="caution">
  The `region` parameter is required for non-EU spaces. For details, refer to the
  [`@storyblok/api-client` reference](/docs/libraries/js/content-delivery-api-client#region).
</Aside>

### Components

Create a Vue component in the `app/storyblok` directory for each block defined in Storyblok. The
module registers every component in the directory and matches the component name against the block’s
technical name, so `Teaser.vue` renders a `teaser` block.

Each component receives a `block` prop that contains the block’s content. Add the `v-editable`
directive to the root element to make the block editable in the Visual Editor.

```vue title="app/storyblok/Teaser.vue" wrap
<script setup>
defineProps({ block: Object });
</script>

<template>
  <div v-editable="block">
    <h2>{{ block.headline }}</h2>
  </div>
</template>
```

To render nested blocks, use `StoryblokBlock`. The module auto-imports it.

```vue title="app/storyblok/Page.vue" wrap
<script setup>
defineProps({ block: Object });
</script>

<template>
  <main v-editable="block">
    <StoryblokBlock
      v-for="nestedBlock in block.body"
      :key="nestedBlock._uid"
      :block="nestedBlock"
    />
  </main>
</template>
```

### Fetching and rendering

Fetch a story with `useAsyncData` and the API client, pass the story to `useStoryblokState()` for
live editing, and render its content with `StoryblokBlock`:

```vue title="app/pages/[...slug].vue" wrap
<script setup>
const slug = useRoute().params.slug;
const path = slug && slug.length > 0 ? slug.join("/") : "home";

const apiClient = useStoryblokClient();
const { data, error } = await useAsyncData(`story:${path}`, async () => {
  const { data, error } = await apiClient.stories.get(path, {
    query: { version: "draft" },
  });
  if (!data) {
    throw createError({
      status: error?.response.status || 502,
      statusText: error?.message,
    });
  }
  return data.story;
});

if (error.value) {
  throw createError({
    status: error.value.status,
    statusText: error.value.statusText,
  });
}

const story = useStoryblokState(data);
</script>

<template>
  <StoryblokBlock v-if="story" :block="story.content" />
</template>
```

The story renders on the server, and `useStoryblokState()` applies changes from the Visual Editor in
the browser.

When a request fails, throw `createError()` with the status from `error.response.status`, so an
unknown slug answers with a 404. Nuxt reads the status only from a top-level `status`, so a
`ClientError` thrown as is becomes a 500. A failure without an HTTP response has status `0` and
becomes a 502.

<Aside type="caution">
  Call `useStoryblokState()` synchronously in `setup`. Inside a composable, call it before any `await`: Nuxt restores the component instance only after a
  top-level `await` in `<script setup>`. `useAsyncData` returns its refs before it resolves, so pass `data` to `useStoryblokState()` first and await the
  result afterwards.
</Aside>

The following composable fetches a story with resolved relations and follows that rule:

```ts title="app/composables/useStory.ts" wrap
export const useStory = async (slug: string, resolveRelations: string[] = []) => {
  const apiClient = useStoryblokClient();
  const asyncData = useAsyncData(`story:${slug}:${resolveRelations.join(",")}`, async () => {
    const { data, error } = await apiClient.stories.get(slug, {
      query: {
        version: "draft",
        ...(resolveRelations.length ? { resolve_relations: resolveRelations.join(",") } : {}),
      },
    });
    if (!data) {
      throw createError({
        status: error?.response.status || 502,
        statusText: error?.message,
      });
    }
    return data.story;
  });

  const story = useStoryblokState(asyncData.data, { resolveRelations });
  const { error } = await asyncData;
  return { story, error };
};
```

### Keep the access token on the server

To keep the access token out of the browser, fetch the story in a
[server route](https://nuxt.com/docs/guide/directory-structure/server) with a token from the private
runtime configuration, and read the route with `useFetch`:

```ts title="server/api/story.ts" wrap
import { createApiClient } from "@storyblok/api-client";

export default defineEventHandler(async (event) => {
  const apiClient = createApiClient({ accessToken: useRuntimeConfig(event).storyblokAccessToken });
  const { data, error } = await apiClient.stories.get("home", { query: { version: "draft" } });
  if (!data) {
    throw createError({ status: 502, statusText: error?.message });
  }
  return { story: data.story };
});
```

```vue title="app/pages/index.vue" wrap
<script setup>
const { data } = await useFetch("/api/story");
const story = useStoryblokState(() => data.value?.story);
</script>

<template>
  <StoryblokBlock v-if="story" :block="story.content" />
</template>
```

Store the token as `storyblokAccessToken` in `runtimeConfig`, outside of `public`.

## API

`@storyblok/nuxt` accepts the following module options and auto-imports the following components and
composables.

### Module options

Configure the module with the `storyblok` key of the Nuxt configuration:

```ts title="nuxt.config.ts" wrap
export default defineNuxtConfig({
  modules: ["@storyblok/nuxt"],
  storyblok: OPTIONS,
});
```

The module accepts the following options:

| Key                 | Description                                                                                                                                                                                                      | Type              |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `componentsDir`     | The directory of the block components. Defaults to `~/storyblok`, which is `app/storyblok` in Nuxt 4 and `storyblok` in Nuxt 3. Set it to `false` to [register block components yourself](#custom-registration). | `string \| false` |
| `fallbackComponent` | The name of a component in `componentsDir` to render for blocks without a component, for example, `"FallbackBlock"`. The build fails if the component doesn’t exist.                                             | `string`          |
| `warnings`          | Logs a warning when `StoryblokBlock` renders nothing. Set it to `false` to silence the warnings. Defaults to `true`.                                                                                             | `boolean`         |
| `devtools`          | Adds a Storyblok tab to Nuxt DevTools. Defaults to `false`.                                                                                                                                                      | `boolean`         |

The module registers every component in `componentsDir`, including subdirectories, under its
component name without a path prefix. `app/storyblok/sub/Teaser.vue` renders a `teaser` block.
`StoryblokBlock` matches the component name against the block’s technical name in any spelling, so
`EmojiRandomizer.vue` renders an `emoji_randomizer` or `emoji-randomizer` block. Client-only
components (`.client.vue`) render only in the browser, as elsewhere in Nuxt. Server-only components
(`.server.vue`) don’t render blocks.

Each block component loads only when a block of its type renders.

### Auto-imports

The module auto-imports the following components, composables, and types from `@storyblok/vue`:

- **Components:** `StoryblokBlock` and `StoryblokRichText`
- **Composables and helpers:** `useStoryblokState`, `useStoryblokEditorEvent`,
  `createRichTextRenderer`, `provideStoryblokBlocks`, `storyblokEditable`, `editableField`, and
  `isInEditor`
- **Types:** `StoryblokBlockData`, `StoryblokBlockComponentProps`, `StoryblokEditableProps`,
  `StoryblokVueRichTextComponentMap`, `StoryblokVueRichTextProps`, `StoryblokRichTextDoc`,
  `StoryblokRichTextInput`, and `LivePreviewStory`

The module also registers the `v-editable` directive. Learn how each one works in the
[@storyblok/vue reference](/docs/libraries/js/vue-sdk#api).

### Custom registration

To register block components in code, for example, from a package, set `componentsDir` to `false`
and install `createStoryblok()` from `@storyblok/vue` in a Nuxt plugin:

```ts title="app/plugins/storyblok.ts" wrap
import { createStoryblok } from "@storyblok/vue";
import Page from "~/components/blocks/Page.vue";
import Teaser from "~/components/blocks/Teaser.vue";

export default defineNuxtPlugin(({ vueApp }) => {
  vueApp.use(createStoryblok({ components: { page: Page, teaser: Teaser } }));
});
```

With `componentsDir: false`, the module still auto-imports the components and composables and
registers `v-editable`.

## Further resources

<LinkCard
  description="Learn how to upgrade an application from version 11.x in the migration guide."
  href="/docs/libraries/js/nuxt-sdk/migration-from-v11"
  title="Migrate to @storyblok/nuxt 12.x"
/>
<LinkCard
  description="Learn about StoryblokBlock, useStoryblokState, StoryblokRichText, and the other APIs in the @storyblok/vue reference."
  href="/docs/libraries/js/vue-sdk"
  title="@storyblok/vue Package Reference"
/>
<LinkCard
  description="Learn how to fetch content from the Content Delivery API in the @storyblok/api-client reference."
  href="/docs/libraries/js/content-delivery-api-client"
  title="@storyblok/api-client Package Reference"
/>
<LinkCard
  description="Find additional examples in the repository playground."
  href="https://github.com/storyblok/monoblok/tree/main/packages/nuxt/playground"
  title="Repository Playground"
/>
<LinkCard
  description="Learn how to integrate Storyblok with Nuxt in the Nuxt guide."
  href="/docs/quickstarts/nuxt"
  title="Nuxt Guide"
/>
<LinkCard
  description="Kickstart a new Nuxt project with the core space blueprint."
  href="https://github.com/storyblok/blueprint-core-nuxt"
  title="Space Blueprint: Nuxt"
/>

## Previous versions

<LinkCard href="/docs/libraries/js/nuxt-sdk/v11" title="@storyblok/nuxt (Version 11.x)" />
<LinkCard href="/docs/libraries/js/nuxt-sdk/v9" title="@storyblok/nuxt (Version 9.x)" />
<LinkCard href="/docs/libraries/js/nuxt-sdk/v8" title="@storyblok/nuxt (Version 8.x)" />
<LinkCard href="/docs/libraries/js/nuxt-sdk/v7" title="@storyblok/nuxt (Version 7.x)" />
````

<!-- target: src/content/docs/docs/libraries/js/nuxt-sdk/migration-from-v11.mdx -->

````mdx
---
title: "Migrate to @storyblok/nuxt 12.x"
description: "Upgrade a Nuxt application from @storyblok/nuxt 11.x to 12.x."
topic: libraries
---

import { LinkCard, Steps, TabItem, Tabs } from "@astrojs/starlight/components";

`@storyblok/nuxt` 12.x no longer fetches data. Version 12.x:

- Removes `useAsyncStoryblok()`, `useStoryblok()`, `useStoryblokApi()`, and `useStoryblokBridge()`,
  and the module options that configured the API client.
- Moves all data fetching to
  [`@storyblok/api-client`](/docs/libraries/js/content-delivery-api-client) and `useAsyncData`.
- Builds on [@storyblok/vue 12.x](/docs/libraries/js/vue-sdk): block components receive `block`
  instead of `blok`, and `StoryblokBlock` replaces `StoryblokComponent`.

This guide explains how to update the configuration, data fetching, and block components of a Nuxt
app.

## Requirements

- **Nuxt** version 3.21 or later
- **Node.js** LTS (version 22.x recommended)

<Aside type="note">
  The examples use the Nuxt 4 directory layout, which keeps application code in `app/`. Nuxt 3 uses
  the project root instead, so drop the `app/` prefix from the paths, for example,
  `storyblok/Teaser.vue` and `composables/useStoryblokClient.ts`.
</Aside>

## Migration steps

Follow these steps to migrate an application:

<Steps>

1. [Upgrade](#update-the-packages) `@storyblok/nuxt` and add `@storyblok/api-client`.
2. [Remove the API client options](#update-the-configuration) from the module configuration, and
   create an API client in a composable.
3. [Replace `useAsyncStoryblok()`](#fetch-and-render) and the other data composables with
   `useAsyncData`, the API client, and `useStoryblokState()`.
4. [Replace `serverStoryblokClient`](#fetch-on-the-server) with an API client in the server route.
5. [Rename `blok` to `block`](#update-block-components) in every block component, and replace
   `StoryblokComponent` with `StoryblokBlock`.
6. [Import rich text utilities](#update-rich-text) from `@storyblok/richtext`, and
   [update type names](#update-types).

</Steps>

## Summary of changes

The following tables list what version 12.x removes and changes.

### Removed

| Removed in version 12.x                                                                                    | Replacement                                                                        |
| ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `useAsyncStoryblok()`, `useStoryblok()`                                                                    | `useAsyncData` with the API client, and `useStoryblokState()`                      |
| `useStoryblokApi()`                                                                                        | `createApiClient()` from `@storyblok/api-client`                                   |
| `useStoryblokBridge()`                                                                                     | `useStoryblokState()` or `useStoryblokEditorEvent()`                               |
| `serverStoryblokClient` from `#storyblok/server`                                                           | `createApiClient()` in the server route                                            |
| The `accessToken`, `apiOptions`, `bridge`, `enableServerClient`, `enableSudoMode`, and `usePlugin` options | An API client created in a composable or server route                              |
| `StoryblokComponent`                                                                                       | `StoryblokBlock`                                                                   |
| The auto-imported `renderRichText` and `Sb*` rich text types                                               | `renderRichText` from `@storyblok/richtext`, and the `StoryblokVueRichText*` types |

The module logs a warning when the configuration still contains a removed option, and ignores the
option.

### Changed

| Change                                                              | What to update                                                                                                                                |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| The block prop is `block` instead of `blok`                         | Rename the prop in every block component.                                                                                                     |
| Only components in `componentsDir` render blocks                    | Move block components that live elsewhere into `componentsDir`, or [register them yourself](/docs/libraries/js/nuxt-sdk#custom-registration). |
| The new `fallbackComponent` option names a fallback block component | Set it to render blocks without a component, for example, `fallbackComponent: "FallbackBlock"`.                                               |
| `useStoryblokRichText()` is now `createRichTextRenderer()`          | Rename the call. The options stay the same.                                                                                                   |
| `StoryblokBlock` warns in production too                            | Fix the cause of the warning, or set `warnings: false` in the module options.                                                                 |

## Update the packages

Upgrade `@storyblok/nuxt` and add `@storyblok/api-client` to the project:

```bash
npm install @storyblok/nuxt@latest @storyblok/api-client
```

## Update the configuration

Remove the API client options from the module configuration and store the access token in the
runtime configuration:

<Tabs>
  <TabItem label="Version 12.x">

```ts title="nuxt.config.ts" wrap
export default defineNuxtConfig({
  modules: ["@storyblok/nuxt"],
  runtimeConfig: {
    public: {
      storyblokAccessToken: "YOUR_ACCESS_TOKEN",
    },
  },
});
```

  </TabItem>
  <TabItem label="Version 11.x">

```ts title="nuxt.config.ts" wrap
export default defineNuxtConfig({
  modules: [
    [
      "@storyblok/nuxt",
      {
        accessToken: "YOUR_ACCESS_TOKEN",
        apiOptions: { region: "eu" },
      },
    ],
  ],
});
```

  </TabItem>
</Tabs>

Create one API client in a composable, and move the `apiOptions` to `createApiClient()`:

```ts title="app/composables/useStoryblokClient.ts" wrap
import { createApiClient } from "@storyblok/api-client";

let apiClient: ReturnType<typeof createApiClient> | undefined;

export const useStoryblokClient = () => {
  apiClient ??= createApiClient({
    accessToken: useRuntimeConfig().public.storyblokAccessToken,
    region: "eu",
  });
  return apiClient;
};
```

A custom `apiOptions.endpoint` becomes `baseUrl`, without the `/v2` path. Learn about the other
options in the [`@storyblok/api-client` reference](/docs/libraries/js/content-delivery-api-client).

`componentsDir` and `devtools` keep their meaning and defaults.

## Fetch and render

In version 11.x, `useAsyncStoryblok()` fetched the story, called `useAsyncData`, and subscribed to
the Storyblok Bridge. In version 12.x, call `useAsyncData` with the API client, and pass the result
to `useStoryblokState()`:

<Tabs>
  <TabItem label="Version 12.x">

```vue title="app/pages/index.vue" wrap
<script setup>
const apiClient = useStoryblokClient();
const { data, error } = await useAsyncData("story:home", async () => {
  const { data, error } = await apiClient.stories.get("home", {
    query: { version: "draft", resolve_relations: "featured-articles.posts" },
  });
  if (!data) {
    throw createError({
      status: error?.response.status || 502,
      statusText: error?.message,
    });
  }
  return data.story;
});

if (error.value) {
  throw createError({
    status: error.value.status,
    statusText: error.value.statusText,
  });
}

const story = useStoryblokState(data, {
  resolveRelations: ["featured-articles.posts"],
});
</script>

<template>
  <StoryblokBlock v-if="story" :block="story.content" />
</template>
```

  </TabItem>
  <TabItem label="Version 11.x">

```vue title="app/pages/index.vue" wrap
<script setup>
const { story, error } = await useAsyncStoryblok("home", {
  api: { version: "draft", resolve_relations: "featured-articles.posts" },
});

if (error.value) {
  throw createError({
    statusCode: error.value.statusCode,
    statusMessage: error.value.statusMessage,
  });
}
</script>

<template>
  <StoryblokComponent v-if="story" :blok="story.content" />
</template>
```

  </TabItem>
</Tabs>

`apiClient.stories.get()` takes the slug without the `cdn/stories/` prefix, and API parameters such
as `version` go in the `query` object. `apiClient.stories.get()` doesn’t throw when a request fails.
It returns `{ data, error }`, with `data` undefined on failure.

In version 11.x, `useAsyncStoryblok()` copied `resolve_relations` and `resolve_links` to the
Storyblok Bridge. In version 12.x, pass `resolveRelations` and `resolveLinks` to
`useStoryblokState()` yourself.

To refetch the story when an editor saves it instead of reloading the page, pass
`onChange: () => refreshNuxtData()` to `useStoryblokState()`.

When a composable wraps this code, call `useStoryblokState()` before the first `await`. Learn more
in the [@storyblok/nuxt reference](/docs/libraries/js/nuxt-sdk#fetching-and-rendering).

## Fetch on the server

In version 11.x, `enableServerClient: true` kept the access token on the server and provided
`serverStoryblokClient` from `#storyblok/server`. In version 12.x, create an API client in the
server route with a token from the private runtime configuration:

<Tabs>
  <TabItem label="Version 12.x">

```ts title="server/api/story.ts" wrap
import { createApiClient } from "@storyblok/api-client";

export default defineEventHandler(async (event) => {
  const apiClient = createApiClient({ accessToken: useRuntimeConfig(event).storyblokAccessToken });
  const { data, error } = await apiClient.stories.get("home", { query: { version: "draft" } });
  if (!data) {
    throw createError({ status: 502, statusText: error?.message });
  }
  return { story: data.story };
});
```

  </TabItem>
  <TabItem label="Version 11.x">

```ts title="server/api/story.ts" wrap
import { serverStoryblokClient } from "#storyblok/server";

export default defineEventHandler(async (event) => {
  const storyblokApi = serverStoryblokClient(event);
  const { data } = await storyblokApi.get("cdn/stories/home", { version: "draft" });
  return { story: data.story };
});
```

  </TabItem>
</Tabs>

Read the route with `useFetch`, and pass the story to `useStoryblokState(() => data.value?.story)`
for live editing.

## Update block components

Every component in `componentsDir` receives a `block` prop instead of `blok`. Rename the prop, keep
`v-editable` on the root element, and render nested blocks with the auto-imported `StoryblokBlock`:

<Tabs>
  <TabItem label="Version 12.x">

```vue title="app/storyblok/Page.vue" wrap
<script setup>
defineProps({ block: Object });
</script>

<template>
  <main v-editable="block">
    <StoryblokBlock
      v-for="nestedBlock in block.body"
      :key="nestedBlock._uid"
      :block="nestedBlock"
    />
  </main>
</template>
```

  </TabItem>
  <TabItem label="Version 11.x">

```vue title="app/storyblok/Page.vue" wrap
<script setup>
defineProps({ blok: Object });
</script>

<template>
  <main v-editable="blok">
    <StoryblokComponent v-for="nestedBlok in blok.body" :key="nestedBlok._uid" :blok="nestedBlok" />
  </main>
</template>
```

  </TabItem>
</Tabs>

`v-editable` no longer adds the `storyblok__outline` class. If styles rely on the class, add it to
the root element of the block component.

## Update rich text

The auto-imported `StoryblokRichText` keeps its props, and `useStoryblokRichText()` is now the
auto-imported `createRichTextRenderer()`, with the same options. Both render embedded blocks through
the components in `componentsDir`. Import `renderRichText`, `splitTableRows`, and the other rich
text utilities from `@storyblok/richtext`.

## Update types

The module auto-imports the renamed types:

| Version 11.x                | Version 12.x                       |
| --------------------------- | ---------------------------------- |
| `SbVueRichTextProps`        | `StoryblokVueRichTextProps`        |
| `SbVueRichTextComponentMap` | `StoryblokVueRichTextComponentMap` |
| `SbRichTextDoc`             | `StoryblokRichTextDoc`             |

The module also auto-imports `StoryblokBlockData` and `StoryblokBlockComponentProps` to type block
components. For the other type changes, refer to the
[@storyblok/vue migration guide](/docs/libraries/js/vue-sdk/migration-from-v11#update-types).

## Further resources

<LinkCard
  description="Find the scenarios in this guide in the repository playground."
  href="https://github.com/storyblok/monoblok/tree/main/packages/nuxt/playground"
  title="Repository Playground"
/>
<LinkCard
  description="Learn about the module options and auto-imports in the @storyblok/nuxt 12.x reference."
  href="/docs/libraries/js/nuxt-sdk"
  title="@storyblok/nuxt Package Reference"
/>
<LinkCard
  description="Learn how to fetch content from the Content Delivery API in the @storyblok/api-client reference."
  href="/docs/libraries/js/content-delivery-api-client"
  title="@storyblok/api-client Package Reference"
/>
````
