import { describe, expect, it } from "vitest";

import { isDeepEqual } from "../utils/is-deep-equal";

describe("isDeepEqual", () => {
  it("should ignore object key order", () => {
    expect(isDeepEqual({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
  });

  it("should detect a nested difference", () => {
    expect(isDeepEqual({ a: { b: [1, 2] } }, { a: { b: [1, 3] } })).toBe(false);
  });

  it("should detect missing keys and array length differences", () => {
    expect(isDeepEqual({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(isDeepEqual([1], [1, 2])).toBe(false);
    expect(isDeepEqual([], {})).toBe(false);
  });

  it("should compare circular values", () => {
    type Node = { id: number; related?: Node };
    const a: Node = { id: 1 };
    a.related = { id: 2, related: a };
    const b: Node = { id: 1 };
    b.related = { id: 2, related: b };
    const c: Node = { id: 1 };
    c.related = { id: 3, related: c };

    expect(isDeepEqual(a, b)).toBe(true);
    expect(isDeepEqual(a, c)).toBe(false);
  });
});
