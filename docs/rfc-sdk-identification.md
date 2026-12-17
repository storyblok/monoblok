# RFC: Let Our SDKs Say Who They Are

**Status:** Draft, for discussion\
**Date:** 2026-12-17\
**Proof of concept:** this pull request (`@storyblok/api-client` and `@storyblok/react`)

## Summary

Most of our SDKs send nothing that identifies them, so we can't tell how many spaces use which one.
We propose to send `SB-Agent` and `SB-Agent-Version` again, but only where it costs site visitors
nothing: on servers, and in the Visual Editor. It works without any setup in the app.

## Why

We want to know which SDKs are in use when we decide what to work on next. Today, our best signal is
npm downloads. They include CI runs, bots, and AI agents, so they say little about real projects. We
only need trends, not exact numbers.

`storyblok-js-client` used to send `SB-Agent`. Custom headers make browsers send a CORS preflight
before the request, which slowed down sites that fetch content in the browser. #618 proposed to drop
the headers in the browser only. #619 then removed `SB-Agent` everywhere, because nothing used it.
This RFC goes back to the scope of #618.

## Goals

- Every request we can label names the SDK and its version.
- No extra request for site visitors.
- No setup, new option, or changed import for developers.

Out of scope: exact numbers, tracking of people or visitors, and which SDK features are used.

## Proposal

### When a client sends the headers

| Where the request comes from           | Content Delivery API | Management API |
| -------------------------------------- | -------------------- | -------------- |
| Server, build, or edge function        | yes                  | yes            |
| Browser, inside the Visual Editor      | yes                  | yes            |
| Browser, anywhere else (site visitors) | **no**               | yes            |

Management API requests already cause a preflight because of `Authorization`, so the headers add
none.

The client detects this on its own:

- **Browser:** `location` exists. We don't check `window`, because web workers have none but send
  preflights too.
- **Visual Editor:** the page runs in an iframe, and its URL has the parameters that `isInEditor()`
  looks for. The client checks once, when it's created, because navigation in a single-page app can
  drop them.

When in doubt, the client sends nothing. A missing label costs us one data point. A wrong one costs
a visitor a round trip.

### How an SDK tells the client its name

With React, Astro, and Svelte, the app creates the `@storyblok/api-client` itself, so the SDK can't
pass anything to it. Instead, the SDK leaves its name in a shared global:

```ts
// SDK, in a function every app calls, such as defineStoryblokBlocks()
globalThis[Symbol.for("@storyblok/sdk")] ??= { name: "SB-REACT", version };

// Client, before each request
const sdk = globalThis[Symbol.for("@storyblok/sdk")] ?? { name: "SB-API-CLIENT", version };
```

- **The client reads it per request,** because our docs create the client before they call
  `defineStoryblokBlocks()`.
- **The SDK sets it in a function, not on import.** Our packages are marked as free of side effects,
  so bundlers may drop code that only runs on import.
- **The first SDK wins.** Nuxt registers before it calls Vue, and Vue before it calls
  `@storyblok/js`, so the request names the package the developer installed.
- **An `SB-Agent` header set by the app stays as it is.**

### Names

| Package                            | `SB-Agent`       | Where it registers                             |
| ---------------------------------- | ---------------- | ---------------------------------------------- |
| `@storyblok/api-client`            | `SB-API-CLIENT`  | itself, if no SDK did (in this PR)             |
| `@storyblok/react`                 | `SB-REACT`       | `defineStoryblokBlocks()` (in this PR)         |
| `@storyblok/astro`                 | `SB-ASTRO`       | `defineStoryblokBlocks()`                      |
| `@storyblok/svelte`                | `SB-SVELTE`      | `defineStoryblokBlocks()`                      |
| `@storyblok/angular`               | `SB-ANGULAR`     | creates the client itself, so it passes a name |
| `@storyblok/nuxt`                  | `SB-NUXT`        | its plugin and its server client               |
| `@storyblok/vue`                   | `SB-VUE`         | its plugin                                     |
| `@storyblok/js`                    | `SB-JS`          | `storyblokInit()`                              |
| `storyblok-js-client`              | `SB-JS-CLIENT`   | itself, if no SDK did                          |
| `@storyblok/management-api-client` | `SB-MAPI-CLIENT` | itself                                         |
| `storyblok` (CLI)                  | `SB-CLI`         | passes a name to its clients                   |

The version comes from `package.json`. The old header had a hardcoded version that nobody updated.

### Swift, Kotlin, and PHP

These SDKs build the request themselves, so they don't need the global. Preflights only exist in
browsers, so Swift and PHP can always send the headers.

| SDK                                   | `SB-Agent`          | Where it sets the headers                             |
| ------------------------------------- | ------------------- | ----------------------------------------------------- |
| `storyblok-swift`                     | `SB-SWIFT`          | `URLRequest(storyblok:)`                              |
| `storyblok-kotlin`                    | `SB-KOTLIN`         | the Ktor plugin, which the content client also uses   |
| `storyblok/php-content-api-client`    | `SB-PHP-CONTENT`    | `request()`, because apps can replace the HTTP client |
| `storyblok/php-management-api-client` | `SB-PHP-MANAGEMENT` | the default headers of its HTTP client                |
| `storyblok/symfony-bundle`            | `SB-SYMFONY`        | passes its name to the content client                 |

Kotlin also builds for browsers (JavaScript and Wasm). Those builds follow the same rule as our
JavaScript clients: no headers for site visitors.

Mobile numbers grow even more slowly, because a new SDK version only counts once the app is released
and installed. This section is based on reading the code. Nothing is built or tested yet.

## What we tested

We built the React playgrounds for production and ran them against the live API. The browser was
headless Chrome, and a plain page with an iframe stood in for the Visual Editor.

| Setup                                          | Preflights per request | `SB-Agent`       |
| ---------------------------------------------- | ---------------------- | ---------------- |
| Single-page app, site visitor                  | 0                      | none             |
| Single-page app, editor URL outside an iframe  | 0                      | none             |
| Single-page app, editor URL inside an iframe   | 1                      | `SB-REACT 8.1.1` |
| Next.js 16 with Server Components, on a server | not applicable         | `SB-REACT 8.1.1` |

Not tested yet: the real Visual Editor, Firefox, Safari, edge runtimes such as Cloudflare Workers,
and every SDK other than React.

## Drawbacks and limits

- **Sites that only fetch in the browser** count only while somebody edits them in the Visual
  Editor.
- **Astro with React components** counts as one of the two, whichever registers first.
- **If the app creates its client in a separate file,** as in our Svelte docs, requests say
  `SB-API-CLIENT` until the blocks have loaded.
- **Next.js includes request headers in its fetch cache key.** An SDK update therefore starts with
  new cache entries.
- **The number grows slowly,** with every project that updates.
- **A global is a hidden link between packages.** It's small, but every SDK has to use the same key.

## Alternatives

- **Send the headers everywhere.** Brings back the preflight for visitors.
- **Put the name in the `Accept` header** (`application/json;sb-agent=…`). Browsers send it without
  a preflight, so it would cover browser-only sites too. It's unusual, and we tested it in Chrome
  only. It stays an option if the gap turns out to matter.
- **A query parameter.** Version 2 of the Content Delivery API rejects unknown ones.
- **A separate tracking request.** We don't want telemetry on our customers' sites.
- **An option or a wrapper around `createApiClient()`.** Needs a change in every app.
- **A shared package for the global.** ADR-0001 keeps the API clients free of shared dependencies,
  and this is a few lines per package.

## Open questions

1. Is the preflight in the Visual Editor acceptable?
2. Is the global fine, or do you see a better way to connect the SDK and the client?
3. Do we need a way to turn the headers off? Today an app can replace the name, but not remove it.
4. Where do we document the headers, so that nobody is surprised by them?

## Next steps

If we agree, this RFC becomes an ADR, and each package gets its own pull request:
`@storyblok/api-client` and `storyblok-js-client` first, then the SDKs. Swift, Kotlin, and PHP
follow in their own repositories.
