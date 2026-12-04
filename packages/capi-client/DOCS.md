<!--
Ships in 1.0.0: keep the current page as `v0.mdx` before these changes land in `index.mdx`.
-->

<!-- target: src/content/docs/docs/libraries/js/content-delivery-api-client/index.mdx#createapiclient -->
<!-- Replaces the `inlineRelations` and `fetch` rows of the `createApiClient()` options table, and removes its `circularRelations` row. -->

| Option            | Description                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inlineRelations` | If `true`, the client replaces resolved relation UUIDs in story content with full story objects, up to two levels deep. Defaults to `false`. Refer to [inline relations](#inline-relations).                                                                                                                                                                                                |
| `fetch`           | A custom `fetch` implementation to use instead of the global `fetch`. Useful for testing or platform-specific fetch wrappers. The wrapper must return the original `Response`. If it returns a rebuilt one (`new Response(body, init)`, response interceptors, Next.js `cacheComponents` prerender caches), an app that reads no stories may see publishes only once cached entries expire. |

<!-- target: src/content/docs/docs/libraries/js/content-delivery-api-client/index.mdx#inline-relations -->
<!-- Replaces the last item of the "When enabled:" list (`Stories that reference each other…`). -->

- Related stories are inlined up to two levels deep, and the result is never circular. Refer to
  [relation depth](#relation-depth).
- With `resolve_relations`, the client sends `resolve_level: 2` unless the request sets
  `resolve_level`.

<!-- target: src/content/docs/docs/libraries/js/content-delivery-api-client/index.mdx#inline-relations -->
<!-- Removes the caution aside about cyclic object references, including both `devalue` examples. -->

<!-- target: src/content/docs/docs/libraries/js/content-delivery-api-client/index.mdx#circular-relations -->
<!-- Replaces the whole "Circular relations" section, heading and badge included. -->

## Relation depth

With `inlineRelations: true`, the client inlines the relations of the requested stories and the
relations of those related stories. Relations one level deeper stay UUID strings, so the result is
never circular. `JSON.stringify` and framework features that serialize data as JSON, such as Astro
island props or Next.js Pages Router props, accept every result.

For example, if story A references story B and story B references story A, the client inlines story
B into story A and a copy of story A into story B. The relation field of that copy keeps the UUID of
story B.

To read a story below the inlined levels, look up its UUID in the `rels` array of the response. If
the story isn't in `rels`, fetch it with the `by_uuids` query parameter of
[`client.stories.list()`](#clientstorieslist).

<!-- target: src/content/docs/docs/libraries/js/content-delivery-api-client/index.mdx#caching -->
<!-- Replaces the `cv` and `flush` rows of the `cache` options table. -->

| Option  | Description                                                                                                                                                                                                                                                                                                                                                                                    |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cv`    | Controls the `cv` (content version) query parameter. `'auto'` (default) attaches the `cv` to published requests, so the CDN serves them from its cache, and with `flush: 'auto'` checks for published content at most once per `cvCheckIntervalMs`. `'manual'` omits `cv` from requests. Use `'manual'` for server-side rendering (SSR) with edge caching when the setup requires stable URLs. |
| `flush` | `'auto'` (default) [flushes the cache](#cache-flush-control) when the API returns a new content version. `'manual'` requires calling `client.flushCache()` explicitly and turns off the check for published content.                                                                                                                                                                           |

<!-- target: src/content/docs/docs/libraries/js/content-delivery-api-client/index.mdx#caching -->
<!-- Inserted as a new row after the `flush` row of the `cache` options table. -->

| Option              | Description                                                                                                                                                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cvCheckIntervalMs` | How often, in milliseconds, the client checks for published content with `cv: 'auto'` and `flush: 'auto'`. Defaults to `300_000` (five minutes), and to `false` in the browser. `false` turns the check off. See [Cache flush control](#cache-flush-control). |

<!-- target: src/content/docs/docs/libraries/js/content-delivery-api-client/index.mdx#cache-strategies -->
<!-- Inserted after the custom handler example. -->

A custom handler that returns `cachedResult` whenever there is one, like the example above, never
checks for published content (see [Cache flush control](#cache-flush-control)). It shows published
changes only once a cached response's TTL expires.

<!-- target: src/content/docs/docs/libraries/js/content-delivery-api-client/index.mdx#cache-flush-control -->
<!-- Inserted after the first paragraph ("By default (`flush: 'auto'`)…"). -->

With `cv: 'auto'` and `flush: 'auto'`, the client checks for published content at most once per
`cvCheckIntervalMs` (five minutes by default), on a published stories read, even when the response
is cached. A long-running server shows publishes without polling or calling `client.flushCache()`.

Effect of the cache strategy on the read that carries the check:

- `'cache-first'` and `'network-first'`: the read waits for the network. On a network error, a 5xx,
  408, 413, or 429, it returns the cached response; other errors, such as a 404, are returned.
- `'swr'`: the change shows one request later.
- Custom handler: the handler decides.

`cvCheckIntervalMs: false` or `flush: 'manual'` turns the check off. In the browser it's off by
default.

<!-- target: src/content/docs/docs/libraries/js/content-delivery-api-client/index.mdx#cache-flush-control -->
<!-- Inserted as a new `### Cost` section after "Cache flush control". -->

### Cost

Each check counts as an API request against your space's plan quota: up to about 288 a day, or 8,800
a month, for each cache. With the default in-memory cache, that's each process or serverless
instance; otherwise each shared provider. Clients that share a cache provider share the check. A
longer `cvCheckIntervalMs` or a shared provider reduces the count.

Options for fresher or cheaper content:

- Fresher: set a shorter `cvCheckIntervalMs`, or set `flush: 'manual'` and call
  `client.flushCache()` from a Storyblok webhook.
- Webhook caveat: use it only when every client shares one cache provider, such as Redis.
  `flushCache()` clears only the calling client's provider, so other processes keep old content for
  up to a week.
- Cheaper: set a longer `cvCheckIntervalMs`, or `false` to turn the check off.

Polling `client.spaces.get()` or reading drafts also picks up publishes.

A job that runs longer than the interval, such as a static build, can see content published while it
runs. Set `flush: 'manual'` to keep one run consistent.

<!-- target: src/content/docs/docs/libraries/js/content-delivery-api-client/index.mdx#rate-limiting -->
<!-- Replaces the `maxConcurrency` row of the `RateLimitConfig` table. -->

| Property            | Default  | Description                                                                                                                            |
| ------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `requestsPerSecond` | Per tier | Fixed number of requests to start per second. Setting it disables tier detection, and all requests share this limit. Capped at `1000`. |

<!-- target: src/content/docs/docs/libraries/js/content-delivery-api-client/index.mdx#rate-limiting -->
<!-- Replaces the text of the Aside note about the `X-RateLimit-Policy` response header. -->

The client paces the requests it starts per second. When the `X-RateLimit-Policy` response header
advertises a lower rate, the client slows down to it, unless `adaptToServerHeaders` is `false`. It
ignores policies that cap simultaneous requests.

<!-- target: src/content/docs/docs/libraries/js/content-delivery-api-client/index.mdx#rate-limiting -->
<!-- Replaces the `undefined` and `number` rows of the `rateLimit` table (the Description cells). -->

| Value       | Description                                                                                                                            |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `undefined` | The default. Auto-detect the per-second tier from the request path and `per_page` query parameter.                                     |
| `number`    | Fixed number of requests to start per second. Setting it disables tier detection, and all requests share this limit. Capped at `1000`. |

<!-- target: src/content/docs/docs/libraries/js/content-delivery-api-client/index.mdx#rate-limiting -->
<!-- Replaces the `adaptToServerHeaders` row of the `RateLimitConfig` table (the Description cell). -->

| Property               | Default | Description                                                                                                                            |
| ---------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `adaptToServerHeaders` | `true`  | Slow down to a lower rate advertised in the `X-RateLimit-Policy` response header. Policies that cap simultaneous requests are ignored. |
