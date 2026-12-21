# Staged docs for @storyblok/js 7.x

<!-- Move the current src/content/docs/docs/libraries/js/js-sdk/index.mdx to v6.mdx (title "@storyblok/js (Version 6.x)") and list it under "Previous versions". -->

<!-- target: src/content/docs/docs/libraries/js/js-sdk/index.mdx -->

---

title: "@storyblok/js (Version 7.x)" description: "@storyblok/js is the official development kit for
JavaScript applications."
---

import { Aside, LinkCard } from "@astrojs/starlight/components";

[@storyblok/js](https://github.com/storyblok/monoblok/tree/main/packages/js) is the official
development kit for JavaScript applications. It provides essential functionalities:

- Fetch content from the Content Delivery API
- Connect frontend components with the Visual Editor
- Render rich text content

`@storyblok/js` re-exports [@storyblok/api-client](/docs/libraries/js/content-delivery-api-client),
[@storyblok/live-preview](/docs/libraries/js/live-preview), and
[@storyblok/richtext](/docs/libraries/js/rich-text), so one package covers all three.

<Aside type="tip">
  Storyblok provides SDKs for [React](/docs/libraries/js/react-sdk), [Astro](/docs/libraries/js/astro-sdk), [Vue](/docs/libraries/js/vue-sdk),
  [Nuxt](/docs/libraries/js/nuxt-sdk), [Svelte](/docs/libraries/js/svelte-sdk), and [Angular](/docs/libraries/js/angular-sdk). For other JavaScript
  frameworks, use `@storyblok/js` directly.
</Aside>

## Requirements

- **Node.js** LTS (version 22.x recommended)
- **Modern web browser** (the latest version of Chrome, Firefox, Safari, or Edge)

## Installation

Add the package to a project:

```bash
npm install @storyblok/js@latest
```

The package ships only as ECMAScript modules (ESM).

## Usage

The following example fetches a story from the
[Content Delivery API](/docs/api/content-delivery/v2), updates it while an editor changes it in the
[Visual Editor](/docs/concepts/visual-editor), and makes its blocks selectable there:

```js
import { createApiClient, onStoryblokEditorEvent, storyblokEditable } from "@storyblok/js";

const client = createApiClient({
  accessToken: "YOUR_ACCESS_TOKEN",
  region: "eu",
  throwOnError: true,
});

function render(story) {
  const editable = storyblokEditable(story.content);
  document.querySelector("#app").innerHTML = `<div
    data-blok-c="${editable["data-blok-c"]}"
    data-blok-uid="${editable["data-blok-uid"]}"
    class="storyblok__outline">
    <h1>${story.content.headline}</h1>
  </div>`;
}

const { data } = await client.stories.get("home", { query: { version: "draft" } });
render(data.story);

onStoryblokEditorEvent((story) => {
  if (story.id === data.story.id && story.content) {
    render(story);
  }
});
```

## API

`@storyblok/js` exports the functions below.

### `createApiClient`

`createApiClient()` creates a client for the Content Delivery API.

```js
createApiClient(options);
```

Learn more about the options and methods in the
[@storyblok/api-client reference](/docs/libraries/js/content-delivery-api-client). `ClientError`,
the error the client throws or returns for a failed request, is also exported.

### `onStoryblokEditorEvent`

`onStoryblokEditorEvent()` calls a function with the story the Visual Editor sends while an editor
changes it, and returns a function that stops listening.

```js
onStoryblokEditorEvent(callback, options);
```

Outside the Visual Editor, `onStoryblokEditorEvent()` does nothing. Learn more in the
[@storyblok/live-preview reference](/docs/libraries/js/live-preview#onstoryblokeditorevent).

### `storyblokEditable`

`storyblokEditable()` accepts a block from the Content Delivery API and returns the `data-blok-c`
and `data-blok-uid` attributes that make the block selectable in the Visual Editor.

```js
storyblokEditable(blok);
```

### `editableField`

`editableField()` accepts a field name and returns the HTML attribute that makes that single field
selectable in the Visual Editor. For an empty field name, it returns an empty object.

```js
editableField("headline"); // { "data-blok-f": "headline" }
```

### `renderRichText`

Learn more in the [@storyblok/richtext reference](/docs/libraries/js/rich-text).

### Deprecated APIs

Version 7.x keeps the following APIs to ease the upgrade from version 6.x. The next major version
removes them:

- `useStoryblokBridge(storyId, callback, options)` calls `callback` with the edited story when the
  page is the Visual Editor preview of the story with ID `storyId`. It accepts `LivePreviewOptions`.
  Use `onStoryblokEditorEvent()` instead.
- `registerStoryblokBridge()` is an alias of `useStoryblokBridge()`.
- `StoryblokBridgeConfigV2` is an alias of `LivePreviewOptions`.
- `SbBlokData` and `SbBlokKeyDataTypes` are aliases of `StoryblokBlockData` and
  `StoryblokBlockDataValue`.
- `ISbStoryData` is the story type that `storyblok types generate` imports. Use the story type that
  `client.stories.get()` returns instead.

## Previous versions

<LinkCard href="/docs/libraries/js/js-sdk/v6" title="@storyblok/js (Version 6.x)" />
<LinkCard href="/docs/libraries/js/js-sdk/v5" title="@storyblok/js (Version 5.x)" />
<LinkCard href="/docs/libraries/js/js-sdk/v4" title="@storyblok/js (Version 4.x)" />

<!-- target: migration guide "Migrate to @storyblok/js 7.x" (linked from the page above, like the Svelte SDK's) -->

# Migrate to @storyblok/js 7.x

Version 7.x replaces `storyblok-js-client` with `@storyblok/api-client` and the bundled Storyblok
Bridge setup with `@storyblok/live-preview`.

## Create the client

Create the client with `createApiClient()`. To match the behavior of version 6.x, set
`throwOnError`, `inlineRelations`, and `inlineLinks`:

```diff
- import { apiPlugin, storyblokInit } from "@storyblok/js";
+ import { createApiClient } from "@storyblok/js";

- const { storyblokApi } = storyblokInit({
-   accessToken: "YOUR_ACCESS_TOKEN",
-   apiOptions: { region: "us" },
-   use: [apiPlugin],
- });
+ const client = createApiClient({
+   accessToken: "YOUR_ACCESS_TOKEN",
+   region: "us",
+   throwOnError: true,
+   inlineRelations: true,
+   inlineLinks: true,
+ });
```

Version 7.x removes `storyblokInit()`, `apiPlugin`, the `use` option for plugins, and their types
(`SbSDKOptions`, `SbInitResult`, `SbPluginFactory`, `SbPluginOptions`, and `StoryblokApiOptions`).
Find the `@storyblok/api-client` equivalents of other `apiOptions` keys, such as `headers`, `fetch`,
`timeout`, `retry`, and `rateLimit`, in the
[@storyblok/api-client reference](/docs/libraries/js/content-delivery-api-client).

## Fetch content

The client has a method per resource instead of a `get()` method for paths. Query parameters go in
`query`:

```diff
- const { data } = await storyblokApi.get("cdn/stories/home", { version: "draft" });
+ const { data } = await client.stories.get("home", { query: { version: "draft" } });
```

The version 6.x methods map to the following client methods:

- `get("cdn/stories/…")` and `getStory()`: `client.stories.get()`
- `get("cdn/stories")`: `client.stories.list()`
- `getAll("cdn/stories")`: `client.stories.iterate()` or `client.stories.pages()`

The client also has a `get()` method, which takes a full path such as `/v2/cdn/stories/home`. A
version 6.x call such as `get("cdn/stories/home", { version: "draft" })` sends a request to a path
that doesn’t exist and fails with a 404 error.

A client from `createApiClient()` caches published content in memory by default, and the version 6.x
client didn’t. Learn more about the `cache` option in the
[@storyblok/api-client reference](/docs/libraries/js/content-delivery-api-client).

## Listen to the Visual Editor

Replace `useStoryblokBridge()` with `onStoryblokEditorEvent()`, which accepts the Storyblok Bridge
options plus `onChange` and `onError`:

```diff
- useStoryblokBridge(story.id, (newStory) => render(newStory));
+ onStoryblokEditorEvent((newStory) => {
+   if (newStory.id === story.id && newStory.content) {
+     render(newStory);
+   }
+ });
```

Live updates require the full Visual Editor URL, with the `_storyblok`, `_storyblok_c`, and
`_storyblok_tk[space_id]` parameters. The Visual Editor adds them to the preview URL.
`useStoryblokBridge()` still works, but it accepts `LivePreviewOptions` only. Pass
`resolveRelations` as an array.

Version 7.x removes the following Storyblok Bridge APIs:

- `loadStoryblokBridge()`, `window.StoryblokBridge`, and `window.storyblokRegisterEvent`: use
  `onStoryblokEditorEvent()`
- The `bridge` and `bridgeUrl` options of `storyblokInit()`: call `onStoryblokEditorEvent()` only
  where you need live updates; the package bundles the Storyblok Bridge
- The `language` option of `useStoryblokBridge()`: the Visual Editor passes the language in the URL

## Update types

Version 7.x removes the following exports:

- `StoryblokClient`: use `createApiClient()`
- The `ISb*` types of `storyblok-js-client`, except `ISbStoryData`: use the types of
  `@storyblok/api-client`, such as `ContentApiClient`
- The `SbRichText*` types: use the `StoryblokRichText*` types
- `ISbEventPayload` and `StoryblokBridgeV2`: use `LivePreviewStory` and `LivePreviewOptions`

Version 7.x renames the following types. The old names still work, but they’re deprecated:

- `SbBlokData`: `StoryblokBlockData`
- `SbBlokKeyDataTypes`: `StoryblokBlockDataValue`, which now includes `null`
- `StoryblokBridgeConfigV2`: `LivePreviewOptions`

## Load the package as ESM

Version 7.x doesn’t include a CommonJS build. Use `import` statements, or `require()` on Node.js
20.19, 22.12, or later. Test runners that load modules as CommonJS, such as Jest, need ESM support
enabled.
