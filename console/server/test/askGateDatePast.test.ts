import { describe, expect, it } from "vitest";
import { datedGoLive } from "../src/inbox/askGate.js";

// a date that names when something already happened is not an opening date; only a day still ahead is held
describe("the ask gate: a past date is not a go-live date", () => {
  it("a date before the ask's day is past, an opening after it still holds", () => {
    expect(datedGoLive("open Log, 6 Dec: your voice notes of 10:17", "2026-12-06")).toBe(false);
    expect(datedGoLive("the posts of 2 December went out", "2026-12-06")).toBe(false);
    expect(datedGoLive("Memo opens to strangers on 12 November", "2026-11-11")).toBe(true);
    expect(datedGoLive("launch on 6 Dec for testers", "2026-12-06")).toBe(true);
    expect(datedGoLive("we launch on 5 January", "2026-12-06")).toBe(true);
    expect(datedGoLive("the launch of 20 December went well", "2027-01-10")).toBe(false);
  });
});
