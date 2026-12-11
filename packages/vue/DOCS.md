---
title: "Migrate to @storyblok/vue 12.x"
description: "Upgrade a Vue application from @storyblok/vue 11.x to 12.x."
topic: libraries
---

<!--
Draft for the docs platform:
src/content/docs/docs/libraries/js/vue-sdk/migration-from-v11.mdx
Delete this file before merge, once the docs platform PR exists.
-->

import { Aside, LinkCard, Steps, TabItem, Tabs } from "@astrojs/starlight/components";

`@storyblok/vue` 12.x fetches stories with
[`@storyblok/api-client`](/docs/libraries/js/content-delivery-api-client) and connects to the Visual
Editor with `@storyblok/live-preview`, instead of `@storyblok/js` and `storyblok-js-client`. The
plugin, the global components, `v-editable`, and `StoryblokRichText` work as in version 11.x.

This guide explains how to update the plugin setup, data fetching, block components, and types of an
app that uses `@storyblok/vue` 11.x.

## Requirements

- **Vue** version 3.4 or later
- **ESM**: version 12.x doesn’t ship a CommonJS build. `require("@storyblok/vue")` works only on
  Node.js versions that support `require()` of ES modules (20.19 or later, 22.12 or later).

## Migration steps

Follow these steps to migrate an application:

<Steps>

1. [Create the API client](#create-the-api-client) with `createApiClient()`, set `inlineRelations`
   and `inlineLinks`, and pass the client to the `StoryblokVue` plugin as `client`.
2. [Replace `useStoryblokApi()`](#fetch-stories) with `useStoryblokClient()`, and update the
   arguments of each request.
3. [Update the `useStoryblok()` calls](#fetch-stories) that check for `null` or update the story.
4. [Rename `blok` to `block`](#update-block-components) in the block components, and replace
   `StoryblokComponent` with `StoryblokBlock`.
5. [Update type imports](#update-types), and [type the story content](#type-the-story-content).

</Steps>

## Create the API client

Version 12.x doesn’t create the API client from the plugin options. Create a client with
`createApiClient()`, which `@storyblok/vue` re-exports, and pass it to the plugin:

<Tabs>
  <TabItem label="Version 12.x">

```ts title="src/main.ts"
import { createApp } from "vue";
import { StoryblokVue, createApiClient } from "@storyblok/vue";
import App from "./App.vue";

const app = createApp(App);

app.use(StoryblokVue, {
  client: createApiClient({
    accessToken: "YOUR_ACCESS_TOKEN",
    region: "eu",
    inlineRelations: true,
    inlineLinks: true,
  }),
});
```

  </TabItem>
  <TabItem label="Version 11.x">

```ts title="src/main.ts"
import { createApp } from "vue";
import { StoryblokVue, apiPlugin } from "@storyblok/vue";
import App from "./App.vue";

const app = createApp(App);

app.use(StoryblokVue, {
  accessToken: "YOUR_ACCESS_TOKEN",
  use: [apiPlugin],
  apiOptions: { region: "eu" },
});
```

  </TabItem>
</Tabs>

<Aside type="caution">
  Set `inlineRelations: true` and `inlineLinks: true` to keep the version 11.x behavior. Version
  11.x replaced the UUIDs of resolved relations and links in the content with the stories.
  `createApiClient()` doesn’t by default, so without these options, a page that uses
  `resolve_relations` or `resolve_links` receives UUIDs instead of stories, without an error.
</Aside>

With both options, the content matches the live updates from the Visual Editor, which always contain
resolved relations and links as stories. The client inlines relations up to two levels deep.

Move the options of the plugin to `createApiClient()`:

| Version 11.x (plugin options)                            | Version 12.x (`createApiClient()`)        |
| -------------------------------------------------------- | ----------------------------------------- |
| `accessToken`                                            | `accessToken`                             |
| `apiOptions.region`                                      | `region`                                  |
| `apiOptions.endpoint: "https://api-us.storyblok.com/v2"` | `baseUrl: "https://api-us.storyblok.com"` |
| `use: [apiPlugin]`                                       | Remove the option.                        |

The plugin keeps the `bridge`, `enableFallbackComponent`, and `customFallbackComponent` options.

## Fetch stories

`useStoryblokApi()` is now `useStoryblokClient()`, and returns the client passed to the plugin:

<Tabs>
  <TabItem label="Version 12.x">

```ts
const client = useStoryblokClient();
const { data } = await client.stories.get("home", { query: { version: "draft" } });
```

  </TabItem>
  <TabItem label="Version 11.x">

```ts
const storyblokApi = useStoryblokApi();
const { data } = await storyblokApi.get("cdn/stories/home", { version: "draft" });
```

  </TabItem>
</Tabs>

`client.stories.get()` takes the slug without the `cdn/stories/` prefix, and API parameters such as
`version` go in the `query` object. The client returns `{ data, error }` instead of throwing when a
request fails. Pass `throwOnError: true` to `createApiClient()` to throw a `ClientError` instead.

Call `useStoryblokClient()` in a component’s `setup`. Elsewhere, import the client from the module
that creates it.

`useStoryblok()` takes the same arguments as in version 11.x, and returns a shallow ref to the
story:

- **The story is never `null`.** `useStoryblok()` throws a `ClientError` when the request fails, for
  a `<Suspense>` boundary or `onErrorCaptured()` to handle.
- **Assign a new story to update the page.** Changes inside `story.value.content` don’t update the
  page.

## Update block components

`StoryblokBlock` replaces `StoryblokComponent`, and passes the block as the `block` prop instead of
`blok`:

<Tabs>
  <TabItem label="Version 12.x">

```vue title="src/components/Page.vue"
<script setup lang="ts">
import type { StoryblokBlockData } from "@storyblok/vue";

defineProps<{ block: StoryblokBlockData }>();
</script>

<template>
  <main v-editable="block">
    <StoryblokBlock v-for="child in block.body" :key="child._uid" :block="child" />
  </main>
</template>
```

  </TabItem>
  <TabItem label="Version 11.x">

```vue title="src/components/Page.vue"
<script setup lang="ts">
import type { SbBlokData } from "@storyblok/vue";

defineProps<{ blok: SbBlokData }>();
</script>

<template>
  <main v-editable="blok">
    <StoryblokComponent v-for="child in blok.body" :key="child._uid" :blok="child" />
  </main>
</template>
```

  </TabItem>
</Tabs>

`StoryblokComponent` and the `blok` prop keep working in version 12.x, and the next major version
removes them. Both `StoryblokBlock` and `StoryblokComponent` pass the block as `blok` to a component
that declares only a `blok` prop, so migrate the block components one at a time, in any order.

## Update types

Version 12.x renames the following types:

| Version 11.x                                      | Version 12.x                                                    |
| ------------------------------------------------- | --------------------------------------------------------------- |
| `ISbStoryData`                                    | `StoryblokStory`                                                |
| `StoryblokClient`                                 | `StoryblokApiClient`                                            |
| `StoryblokBridgeConfigV2`                         | `LivePreviewOptions`                                            |
| `SbBlokData` (deprecated)                         | `StoryblokBlockData`                                            |
| `SbBlokKeyDataTypes` (deprecated)                 | `StoryblokBlockDataValue`                                       |
| `SbVueSDKOptions` (deprecated)                    | `StoryblokVueOptions`                                           |
| `SbVueRichTextProps`, `SbVueRichTextComponentMap` | `StoryblokVueRichTextProps`, `StoryblokVueRichTextComponentMap` |

The API client types the story content by the space’s schema. Learn more in the
[TypeScript section of the package reference](/docs/libraries/js/vue-sdk#typescript).

## Type the story content

Version 11.x typed the content of a story as `any`. In version 12.x, a client without a schema types
each content field as a union of every field type, so TypeScript reports errors in code that version
11.x accepted:

```ts
const story = await useStoryblok("home");
story.value.content.body.map((block) => block._uid);
// Error: Property 'map' does not exist on type 'string | number | boolean | ...'
```

Register a schema to type the content. Generate the `Schema` type with the
[Storyblok CLI](/docs/tooling/cli/types/generate#types-for-the-new-sdk-architecture), pass it to
`withTypes()`, and register the client’s type:

```ts title="src/storyblok.ts"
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

Without a schema, check a field’s type before using it, for example with `Array.isArray()`.

## Further resources

<LinkCard
  description="Learn about every component, composable, and helper in the @storyblok/vue 12.x reference."
  href="/docs/libraries/js/vue-sdk"
  title="@storyblok/vue (Version 12.x) Package Reference"
/> <LinkCard
  description="Learn how to fetch content from the Content Delivery API in the @storyblok/api-client reference."
  href="/docs/libraries/js/content-delivery-api-client"
  title="@storyblok/api-client Package Reference"
/>
