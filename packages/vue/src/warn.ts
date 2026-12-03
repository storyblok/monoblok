/**
 * Most distinct warnings printed. Block types come from content, and Nuxt
 * creates an app per request, so the set lives at module level: each warning
 * prints once per server, not once per request, and made-up block types can't
 * grow it, or the log, for the life of the server.
 */
const MAX_WARNINGS = 100;

const warned = new Set<string>();

/** Logs `message` once per `key`, up to {@link MAX_WARNINGS} distinct keys. */
export function warnOnce(key: string, message: string): void {
  if (warned.has(key) || warned.size >= MAX_WARNINGS) return;
  warned.add(key);
  console.warn(message);
}

/** Test-only: lets each test observe the once-per-key warnings. */
export function resetWarnings(): void {
  warned.clear();
}
