<!--
Ships in 1.0.0: keep the current page as `v0.mdx` before these changes land in `index.mdx`.
-->

<!-- target: src/content/docs/docs/libraries/js/content-delivery-api-client/index.mdx#createapiclient -->
<!-- Replaces the `fetch` row of the `createApiClient()` options table. -->

| Option  | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fetch` | A custom `fetch` implementation to use instead of the global `fetch`. Useful for testing or platform-specific fetch wrappers. The client learns the current `cv` from the final `response.url` a request was redirected to, so a wrapper must return the original `Response`. A rebuilt one loses the URL; then only story responses teach a `cv`, and an app that reads no stories caches with the TTL alone. This includes `new Response(body, init)` in a wrapper or response interceptor, and Next.js `cacheComponents` prerender caches. |

<!-- target: src/content/docs/docs/libraries/js/content-delivery-api-client/index.mdx#caching -->
<!-- Replaces the `cv` and `flush` rows of the `cache` options table. -->

| Option  | Description                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cv`    | Controls the `cv` (content version) query parameter. `'auto'` (default) attaches the tracked `cv` to published requests, so the CDN serves them from its cache, and with `flush: 'auto'` checks it against the API at most once per `cvCheckIntervalMs`. `'manual'` omits `cv` from requests but still tracks it internally. Use `'manual'` for server-side rendering (SSR) with edge caching when the setup requires stable URLs. |
| `flush` | `'auto'` (default) [flushes the cache](#cache-flush-control) when the API returns a new content version. `'manual'` requires calling `client.flushCache()` explicitly and turns off the `cv` check.                                                                                                                                                                                                                                |

<!-- target: src/content/docs/docs/libraries/js/content-delivery-api-client/index.mdx#caching -->
<!-- Inserted as a new row after the `flush` row of the `cache` options table. -->

| Option              | Description                                                                                                                                                                                                                                               |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cvCheckIntervalMs` | How often, in milliseconds, the client checks the tracked `cv` against the API with `cv: 'auto'` and `flush: 'auto'`. Defaults to `300_000`, and to `false` in the browser. `false` turns the check off. See [Cache flush control](#cache-flush-control). |

<!-- target: src/content/docs/docs/libraries/js/content-delivery-api-client/index.mdx#cache-strategies -->
<!-- Inserted after the custom handler example. -->

A custom handler that returns `cachedResult` whenever there is one, like the example above, never
sends the `cv` check described in [Cache flush control](#cache-flush-control), so it shows published
changes only once a cached response's TTL expires.

<!-- target: src/content/docs/docs/libraries/js/content-delivery-api-client/index.mdx#cache-flush-control -->
<!-- Inserted after the first paragraph ("By default (`flush: 'auto'`)…"). -->

The CDN keeps serving the snapshot of a `cv` it holds after content is published. With `cv: 'auto'`
and `flush: 'auto'`, the client therefore sends a published request for stories without the `cv` at
most once every five minutes (`cvCheckIntervalMs`), even if the cache holds a response for it. The
API redirects that request to the current `cv`, so the client picks up published changes without
polling the spaces endpoint or calling `client.flushCache()`.

- With `'cache-first'` and `'network-first'`, that request waits for the network. If it fails with a
  network error, a 5xx, 408, 413 or 429 once its retries are exhausted, the client returns the
  cached response; any other error, such as a 404, is returned as usual.
- With `'swr'`, the request runs as the background revalidation, so the changes appear one request
  later.
- A custom strategy handler decides whether that request uses the network.
- In the browser, the client sends no such request by default: each page load already gets the
  current `cv`, and a request per open tab adds up across visitors. Set `cvCheckIntervalMs` to send
  it there too.
- With `cvCheckIntervalMs: false` or `flush: 'manual'`, the client sends no such request.

Clients that share a cache provider object send one such request per interval. Clients with separate
provider objects over one store, such as a Redis client per request, share it once it completed;
requests racing when the interval ends can each send one.

<!-- target: src/content/docs/docs/libraries/js/content-delivery-api-client/index.mdx#cache-flush-control -->
<!-- Inserted as a new `### Cost and migration` section after "Cache flush control". -->

### Cost and migration

Since 1.0.0, the check costs up to about one redirected request every five minutes for each cache on
the server that reads stories: per process or serverless instance with the default in-memory cache,
or per shared provider. It's sent even when every response is cached. In the browser it's off by
default. Each check counts as an API request against your space's plan quota: up to about 288 a day,
or 8,800 a month, for each such cache with the default five-minute window. A shared cache provider
or a longer `cvCheckIntervalMs` reduces it.

- If you invalidate from a Storyblok webhook and every client shares one cache provider, such as
  Redis, set `flush: 'manual'` and call `client.flushCache()` from the webhook. That turns the check
  off. `flushCache()` clears only the provider of the client that calls it, so with a cache per
  process, the processes the webhook doesn't reach keep the old snapshot for up to a week. In that
  case, keep the check on or set a longer `cvCheckIntervalMs`.
- To show published changes sooner, set a shorter `cvCheckIntervalMs`, at the cost of more requests,
  or invalidate from a webhook as above.
- To check less often, for example across many serverless instances, set a longer
  `cvCheckIntervalMs`. `false` turns the check off.
- If you poll `client.spaces.get()` or read drafts, those still notice published changes as before;
  the check is the fallback when neither happens.
- A job that runs longer than the interval, such as a static build, can see changes published while
  it runs. Set `flush: 'manual'` to keep the content of one run consistent.
