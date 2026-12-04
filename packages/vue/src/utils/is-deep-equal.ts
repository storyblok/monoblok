/**
 * Structural equality for JSON-shaped values (primitives, arrays, plain
 * objects). Ignores object key order and stops at the first difference.
 *
 * Handles circular values: `@storyblok/api-client` with `inlineRelations`
 * returns stories whose related stories can reference each other. A pair
 * already being compared counts as equal, since any difference inside it is
 * found where its comparison started.
 *
 * Kept in sync with the copy in `@storyblok/react`.
 */
export function isDeepEqual(
  a: unknown,
  b: unknown,
  seen = new WeakMap<object, Set<object>>(),
): boolean {
  if (a === b) {
    return true;
  }
  if (!isRecord(a) || !isRecord(b)) {
    return false;
  }
  const seenWithA = seen.get(a);
  if (seenWithA?.has(b)) {
    return true;
  }
  if (seenWithA) {
    seenWithA.add(b);
  } else {
    seen.set(a, new Set([b]));
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => isDeepEqual(item, b[index], seen))
    );
  }
  const aKeys = Object.keys(a);
  return (
    aKeys.length === Object.keys(b).length &&
    aKeys.every(
      (key) => Object.prototype.hasOwnProperty.call(b, key) && isDeepEqual(a[key], b[key], seen),
    )
  );
}

function isRecord(value: unknown): value is Record<string | number, unknown> {
  return typeof value === "object" && value !== null;
}
