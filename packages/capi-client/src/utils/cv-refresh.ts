import type { CacheProvider } from "./cache";

/**
 * How long the known `cv` is sent before a published read goes out without it, so the origin
 * redirects it to the current one. See ADR-0036.
 */
export const DEFAULT_CV_CHECK_INTERVAL_MS = 60_000;

export const defaultCvCheckIntervalMs = (): number | false =>
  typeof window === "undefined" ? DEFAULT_CV_CHECK_INTERVAL_MS : false;

/**
 * When the known `cv` was last learned or checked, kept apart from the version watermarks so
 * a check never rewrites them. It expires with the window, so a missing entry reads as due.
 */
export const cvCheckedKey = (tokenId: string) => `sb:cv-checked:v1:${tokenId}`;

/**
 * Wall-clock milliseconds, comparable with the check times other processes write. Not
 * `Date.now()`: Next.js Cache Components rejects reading it before a request while prerendering.
 */
export const readCvClock = () => performance.timeOrigin + performance.now();

/**
 * Recorded in place of a check time once a check taught no `cv`, e.g. because a custom `fetch`
 * dropped the response URL: no check can teach one there.
 */
export const CV_CHECK_OFF = "off";

/** A shared store forgets it after a day, so a fixed `fetch` gets checks back without a flush. */
export const CV_CHECK_OFF_TTL_MS = 86_400_000;

type CvCheckRecord = number | typeof CV_CHECK_OFF;

/**
 * A time more than a window ahead comes from a clock running ahead, which must not suppress
 * checks. A slightly earlier clock than the one that wrote it still sees the window as running.
 */
export const isCvCheckDue = (
  checkedAt: CvCheckRecord | undefined,
  now: number,
  intervalMs: number,
) =>
  checkedAt !== CV_CHECK_OFF &&
  (checkedAt === undefined || checkedAt - now > intervalMs || now - checkedAt >= intervalMs);

/**
 * The last check time this process knows, per provider and key. It answers most reads without
 * a provider round trip, and it keeps concurrent reads, which would all read the shared entry
 * before any writes it, from all claiming the check.
 */
const localCheckTimes = new WeakMap<CacheProvider, Map<string, CvCheckRecord>>();

const localCheckTimesOf = (provider: CacheProvider) => {
  let times = localCheckTimes.get(provider);
  if (!times) {
    times = new Map();
    localCheckTimes.set(provider, times);
  }
  return times;
};

/** Records a check or a learned `cv` locally and in the provider, never failing the read. */
export const recordCvChecked = async (
  provider: CacheProvider,
  key: string,
  checkedAt: number,
  intervalMs: number,
) => {
  localCheckTimesOf(provider).set(key, checkedAt);
  await provider.set(key, { value: checkedAt, ttlMs: intervalMs }).catch(() => undefined);
};

/** Turns the check off locally and in the provider, never failing the read. */
export const recordCvCheckOff = async (provider: CacheProvider, key: string) => {
  localCheckTimesOf(provider).set(key, CV_CHECK_OFF);
  await provider
    .set(key, { value: CV_CHECK_OFF, ttlMs: CV_CHECK_OFF_TTL_MS })
    .catch(() => undefined);
};

/**
 * The check time other processes recorded, read only when this process's own says a check is
 * due, so a read can fetch it alongside the entry.
 */
export const readSharedCvCheckTime = (
  provider: CacheProvider,
  key: string,
  now: number,
  intervalMs: number,
): Promise<CvCheckRecord | undefined> | undefined =>
  isCvCheckDue(localCheckTimesOf(provider).get(key), now, intervalMs)
    ? provider
        .get<CvCheckRecord>(key)
        .then((entry) => entry?.value)
        .catch(() => undefined)
    : undefined;

/**
 * Claims the check of the known `cv` when its window has elapsed by both the local and the
 * shared time. Synchronous, so only the first of concurrent reads gets a claim; releasing it
 * lets the next read claim it instead. The claimant records the check once it is answered.
 */
export const claimCvCheck = (
  provider: CacheProvider,
  key: string,
  now: number,
  intervalMs: number,
  sharedCheckedAt: CvCheckRecord | undefined,
): { claimedAt: number; release: () => void } | undefined => {
  const times = localCheckTimesOf(provider);
  if (!isCvCheckDue(times.get(key), now, intervalMs)) {
    return undefined;
  }
  if (sharedCheckedAt !== undefined && !isCvCheckDue(sharedCheckedAt, now, intervalMs)) {
    times.set(key, sharedCheckedAt);
    return undefined;
  }
  times.set(key, now);
  return {
    claimedAt: now,
    release: () => {
      if (times.get(key) === now) {
        times.delete(key);
      }
    },
  };
};
