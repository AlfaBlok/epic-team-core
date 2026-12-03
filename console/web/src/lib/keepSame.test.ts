import { describe, expect, it } from "vitest";
import { keepSame } from "./data";

// a poll that brings the same answer keeps the object already drawn, so nothing draws again.
describe("keepSame", () => {
  it("keeps the shown object when the new answer has the same content", () => {
    const shown = { cards: [{ id: "a", title: "One" }], asOf: "x" };
    const again = { cards: [{ id: "a", title: "One" }], asOf: "x" };
    expect(keepSame(shown, again)).toBe(shown);
  });
  it("takes the new answer when anything changed", () => {
    const shown = { cards: [{ id: "a", title: "One" }] };
    const next = { cards: [{ id: "a", title: "Two" }] };
    expect(keepSame(shown, next)).toBe(next);
    // and compares the next poll against the new one
    expect(keepSame(next, { cards: [{ id: "a", title: "Two" }] })).toBe(next);
  });
  it("takes the first answer and plain values as they come", () => {
    const first = [1, 2];
    expect(keepSame(undefined, first)).toBe(first);
    expect(keepSame(3 as number, 3)).toBe(3);
    expect(keepSame({ a: 1 } as object | null, null)).toBe(null);
  });
});
