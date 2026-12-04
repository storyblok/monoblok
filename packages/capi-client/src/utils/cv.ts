import { cdnResourceOf, isDraftRequest, isStoriesRequest, shouldUseCache } from "./request";

const LINKS_RESOURCE = "links";

/**
 * Whether the caller pinned a `cv`. Only a positive `cv` is a version: `storyblok-js-client`
 * uses `0` for "unknown", and treating it as a pin would key requests under a `cv` the API
 * redirects away from.
 */
export const isCvPinned = (value: unknown): boolean => Number(value) > 0;

/**
 * Reads the `cv` a response body reports. Non-positive values are ignored: the API
 * redirects `cv=0` like any `cv` the edge doesn't hold.
 */
export const extractCv = (maybeData: unknown) => {
  if (!maybeData || typeof maybeData !== "object" || !("cv" in maybeData)) {
    return undefined;
  }

  return typeof maybeData.cv === "number" && maybeData.cv > 0 ? maybeData.cv : undefined;
};

const toCv = (value: unknown) => {
  const cv = Number(value);
  return Number.isSafeInteger(cv) && cv > 0 ? cv : undefined;
};

/** The CDN serves the last of several `cv` parameters, so that one names the snapshot. */
const extractCvFromUrl = (url: string | undefined) => {
  if (!url) {
    return undefined;
  }
  let cvs: string[];
  try {
    cvs = new URL(url).searchParams.getAll("cv");
  } catch {
    return undefined;
  }
  return toCv(cvs[cvs.length - 1]);
};

/**
 * Reads the `cv` of the snapshot a response was served from: the body's, else the final URL's,
 * the only source for `/cdn/links` and `/cdn/tags`. Only a cacheable published request's URL
 * names the served snapshot; draft and `/cdn/spaces/me` URLs keep whatever `cv` the caller
 * sent.
 *
 * The served snapshot isn't necessarily the current one, see `extractCurrentCv`.
 */
export const extractServedCv = (
  result: { data?: unknown; response?: Pick<Response, "url"> },
  request: { method: string; path: string; query: Record<string, unknown> },
) => {
  const bodyCv = extractCv(result.data);
  if (bodyCv !== undefined || !shouldUseCache(request.method, request.path, request.query)) {
    return bodyCv;
  }
  return extractCvFromUrl(result.response?.url);
};

/**
 * Reads the `cv` a cacheable published response proves current: the one its final URL carries
 * when that differs from the `cv` sent, which only an origin redirect to the current `cv` does.
 *
 * Not every endpoint is redirected in every space (`/cdn/tags` never is), and the edge answers
 * a request it doesn't redirect from whatever it cached for that URL, up to a week ago. So a
 * body `cv`, or a URL `cv` equal to the one sent, proves nothing.
 *
 * Links don't teach one: an app that reads only links would send it from then on, and the edge
 * serves that snapshot for up to a week. Without a `cv`, the origin redirects them to the current
 * one.
 *
 * A `Response` rebuilt on its way to the client has no URL, and a proxy that follows the
 * redirect itself returns its own URL, without a `cv` or with the one sent. Then a stories body
 * `cv` counts when none was sent, which is old only in a space whose API doesn't redirect, or
 * when it is higher than the one sent, which only a redirect serves.
 */
export const extractCurrentCv = (
  result: {
    data?: unknown;
    request?: Pick<Request, "url">;
    response?: Pick<Response, "url">;
  },
  request: { method: string; path: string; query: Record<string, unknown> },
) => {
  if (
    !shouldUseCache(request.method, request.path, request.query) ||
    cdnResourceOf(request.path) === LINKS_RESOURCE
  ) {
    return undefined;
  }
  const url = result.response?.url;
  const urlCv = extractCvFromUrl(url);
  const sentCv = extractSentCv(result, request.query);
  if (url && urlCv !== sentCv) {
    return urlCv;
  }
  const bodyCv = isStoriesRequest(request.path) ? extractCv(result.data) : undefined;
  if (!url || sentCv === undefined) {
    return bodyCv;
  }
  return bodyCv !== undefined && bodyCv > sentCv ? bodyCv : undefined;
};

/** The `cv` a request went out with, read from its URL: a `get()` path can carry one too. */
export const extractSentCv = (
  result: { request?: Pick<Request, "url"> },
  query: Record<string, unknown>,
) => (result.request ? extractCvFromUrl(result.request.url) : toCv(query.cv));

/**
 * Reads `space.version` from a `/cdn/spaces/me` response. A change signal only, never sent
 * as a `cv`: a Minimum Cache TTL floors the `cv` into buckets but not `space.version`.
 */
export const extractSpaceVersion = (maybeData: unknown) => {
  if (!maybeData || typeof maybeData !== "object" || !("space" in maybeData)) {
    return undefined;
  }

  const space = maybeData.space;
  if (!space || typeof space !== "object" || !("version" in space)) {
    return undefined;
  }

  return typeof space.version === "number" ? space.version : undefined;
};

export const applyCvToQuery = (query: Record<string, unknown>, cv: number) => {
  if (isDraftRequest(query)) {
    return query;
  }

  if (query.cv !== undefined) {
    return query;
  }

  return {
    ...query,
    cv,
  };
};
