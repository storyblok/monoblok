/**
 * Options removed in v12, when the module stopped fetching data. Fetch with
 * `@storyblok/api-client` (or `$fetch`) and `useAsyncData` instead.
 */
const REMOVED_OPTIONS = [
  "accessToken",
  "apiOptions",
  "bridge",
  "enableServerClient",
  "enableSudoMode",
  "usePlugin",
];

/**
 * Warning for removed v11 options present in `options`, or `undefined` when
 * there are none. The options are otherwise silently ignored.
 */
export function removedOptionsWarning(options: object): string | undefined {
  const removed = REMOVED_OPTIONS.filter((name) => name in options);
  if (!removed.length) return undefined;
  const names = removed.map((name) => `\`storyblok.${name}\``).join(", ");
  return (
    `${names} ${removed.length > 1 ? "were" : "was"} removed in v12 and ignored. ` +
    "The module no longer fetches data: create a client with `@storyblok/api-client`, " +
    "fetch with `useAsyncData`, and pass the story to `useStoryblokState`."
  );
}
