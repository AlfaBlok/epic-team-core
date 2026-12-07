import { describe, expect, it } from "vitest";
import { reviewSince } from "./inbox";
import { cameBack } from "./sentRows";

// his answer at 23:07Z, the reworked card landed as it is at 23:12Z with no row date: it is his card again.
describe("a landed card he answered before comes back", () => {
  const answered = { at: Date.parse("2026-12-06T23:07:08.351Z") };
  it("reads the landing time when the row date is missing", () => {
    const since = reviewSince({ landed: { since: "2026-12-06T23:12:30.391Z", note: "" } });
    expect(cameBack(answered, since)).toBe(true);
  });
  it("the later of the two wins", () => {
    expect(reviewSince({ inboxSince: "2026-12-06T21:52:24Z", landed: { since: "2026-12-06T23:12:30Z", note: "" } })).toBe("2026-12-06T23:12:30Z");
    expect(reviewSince({ inboxSince: "2026-12-06T23:20:00Z", landed: { since: "2026-12-06T23:12:30Z", note: "" } })).toBe("2026-12-06T23:20:00Z");
    expect(reviewSince({})).toBeUndefined();
  });
});
