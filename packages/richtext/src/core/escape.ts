const ESCAPABLE = /[&<>"']/g;

/**
 * Replaces `&`, `<`, `>`, `"` and `'` using `entities`. Returns the input
 * unchanged, without allocating, when there is nothing to escape (the common
 * case for rich text); otherwise joins slices between the matches, which is
 * faster than `String#replace` with a callback.
 * @internal
 */
export function escapeChars(str: string, entities: Readonly<Record<string, string>>): string {
  ESCAPABLE.lastIndex = 0;
  let match = ESCAPABLE.exec(str);
  if (match === null) {
    return str;
  }
  let out = "";
  let last = 0;
  do {
    const i = match.index;
    if (last !== i) {
      out += str.slice(last, i);
    }
    out += entities[str[i]!];
    last = i + 1;
    match = ESCAPABLE.exec(str);
  } while (match !== null);
  return last !== str.length ? out + str.slice(last) : out;
}
