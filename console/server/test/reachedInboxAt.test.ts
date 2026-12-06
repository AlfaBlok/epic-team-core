import { describe, expect, it } from "vitest";
import { reachedInboxAt } from "../src/review/inboxSince.js";

// (the owner 6 Dec, vn_19b527e5: "how long has it been in the inbox for"): a card's age counts from when it
// reached his inbox: after its check (at most the 30 minute hold) and after a snooze he set, never from its dispatch.
describe("reachedInboxAt", () => {
  const now = Date.parse("2026-12-06T22:00:00Z");
  it("is the row's turn to review when no check held it", () => {
    expect(reachedInboxAt({ entered: "2026-12-06T10:00:00Z", gatePassed: "2026-12-06T09:58:00Z", now })).toBe("2026-12-06T10:00:00.000Z");
  });
  it("waits for its passing check, at most the 30 minute hold", () => {
    expect(reachedInboxAt({ entered: "2026-12-06T10:00:00Z", gatePassed: "2026-12-06T10:12:00Z", now })).toBe("2026-12-06T10:12:00.000Z");
    expect(reachedInboxAt({ entered: "2026-12-06T10:00:00Z", gatePassed: "2026-12-06T13:00:00Z", now })).toBe("2026-12-06T10:30:00.000Z");
  });
  it("comes back when a past snooze ended, a day snooze at that day's start", () => {
    expect(reachedInboxAt({ entered: "2026-12-04T11:00:00Z", snoozeEnd: "2026-12-06T03:56Z", now })).toBe("2026-12-06T03:56:00.000Z");
    expect(reachedInboxAt({ entered: "2026-12-04T11:00:00Z", snoozeEnd: "2026-12-06", now })).toBe("2026-12-06T00:00:00.000Z");
    // a snooze still running, or one that ended before the card came, changes nothing
    expect(reachedInboxAt({ entered: "2026-12-04T11:00:00Z", snoozeEnd: "2026-12-07T00:00Z", now })).toBe("2026-12-04T11:00:00.000Z");
    expect(reachedInboxAt({ entered: "2026-12-04T11:00:00Z", snoozeEnd: "2026-12-01", now })).toBe("2026-12-04T11:00:00.000Z");
  });
  it("uses the check's time when git has not answered, nothing when nothing is known", () => {
    expect(reachedInboxAt({ gatePassed: "2026-12-06T10:12:00Z", now })).toBe("2026-12-06T10:12:00.000Z");
    expect(reachedInboxAt({ now })).toBeUndefined();
  });
});
