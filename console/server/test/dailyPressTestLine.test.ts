import { describe, expect, it } from "vitest";
import { dayLine } from "../src/press/dailyTest.js";

/** the day's line names which press gave the slowest reply, so a slow day says which button to look at. */
describe("press test day line", () => {
  it("names the press with the slowest reply", () => {
    const line = dayLine({
      day: "2026-12-09", at: "2026-12-09T04:07:00Z", ok: true, reason: "timer", failures: [],
      presses: [
        { kind: "snooze", target: "E907-S3", status: 200, state: "landed", replyMs: 300 },
        { kind: "feedback", target: "E907-S4", status: 200, state: "landed", replyMs: 1484 },
        { kind: "deny", target: "E907-S5", status: 200, state: "landed" },
      ],
      health: { before: { presses: 4, failed: 1 }, after: { presses: 11, failed: 1 } },
    } as unknown as Parameters<typeof dayLine>[0]);
    expect(line).toContain("slowest reply 1484 ms (feedback)");
    expect(line).toContain("3 of 3 presses landed");
  });
});
