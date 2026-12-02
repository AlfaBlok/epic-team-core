import { describe, expect, it } from "vitest";
import { FAILED_WAKES_ALERT_KIND, failedWakesAction, failedWakesAlert, failedWakesQuestion, fleetAlert, fleetStreak, openFailedWakesAsk, wakeStreak } from "../src/cycle/failedWakes.js";
import { askLine } from "../src/inbox/raise.js";
import type { Run } from "../src/store.js";

/** 3 failed wakes in a row of one persona = one inbox card; the next wake that works takes it out. */
let i = 0;
const run = (outcome: Run["outcome"], extra: Partial<Run> = {}): Run =>
  ({ id: `r${++i}`, assignmentId: "a", kind: "wake", outcome, summary: outcome === "failed" ? "T3 turn failed (Provider error: Insufficient context allowance)" : "ok", startedAt: `2026-11-19T0${i % 10}:00:00.000Z`, endedAt: "2026-11-19T10:00:00Z", ...extra }) as Run;

describe("wakeStreak", () => {
  it("three failed wakes in a row (newest first) are a streak; two are not", () => {
    expect(wakeStreak([run("failed"), run("failed"), run("progressed")])).toBeUndefined();
    const s = wakeStreak([run("failed"), run("failed"), run("failed"), run("progressed")]);
    expect(s?.state).toBe("failed");
    expect(s && s.state === "failed" && s.runs).toHaveLength(3);
  });
  it("skips, deferred, stopped, running and child runs do not break or count", () => {
    const s = wakeStreak([
      run("failed"),
      run("idle", { summary: "skipped: nothing new since r0 (x)" }),
      run("deferred"),
      run("running", { endedAt: undefined }),
      run("progressed", { parentRunId: "p" }),
      run("failed"),
      run("stopped"),
      run("failed"),
    ]);
    expect(s?.state).toBe("failed");
  });
  it("a newest wake that worked is ok (the card comes out)", () => {
    expect(wakeStreak([run("monitoring"), run("failed"), run("failed"), run("failed")])).toEqual({ state: "ok" });
  });
});

describe("the card", () => {
  it("is a stable question found again in the spine once raised, the error in its recommend", () => {
    const q = failedWakesQuestion("Delivery Manager", "Team unattended");
    expect(q).toBe(failedWakesQuestion("Delivery Manager", "Team unattended"));
    const runs = [run("failed"), run("failed"), run("failed")];
    const line = askLine("E907-A1", { question: q, proposedAction: failedWakesAction(runs), askedBy: "the console's failed-wakes watch", kind: "decide" }, "2026-11-19");
    expect(line).toContain("Insufficient context allowance");
    const spine = `# E907: x\n\n## Waiting on\n\n${line}\n`;
    expect(openFailedWakesAsk(spine, q)).toBe("E907-A1");
    expect(openFailedWakesAsk(spine, failedWakesQuestion("Writer", "Team unattended"))).toBeUndefined();
  });
});

describe("the alarm that reaches the owner", () => {
  it("a simulated streak alarms once, at its third failure, never at the fourth or later", () => {
    // newest first: the wake before the streak worked, then 1, 2, 3, 4 failures
    const ok = run("progressed");
    const f = [run("failed", { summary: "worker unavailable: start failed (exit 1): ssh to host1 not reachable after 48 attempts" }), run("failed"), run("failed"), run("failed")];
    const after = (k: number) => wakeStreak([...f.slice(0, k), ok]); // the newest k wakes failed, the one before worked
    expect(after(2)).toBeUndefined();
    const third = after(3);
    expect(third && third.state === "failed" && third.fresh).toBe(true);
    const fourth = after(4);
    expect(fourth && fourth.state === "failed" && fourth.fresh).toBe(false);
    // no wake ever worked: the third failure is still fresh
    const none = wakeStreak([run("failed"), run("failed"), run("failed")]);
    expect(none && none.state === "failed" && none.fresh).toBe(true);
  });
  it("names the team, the persona, the count, the newest error and his inbox", () => {
    const runs = [run("failed", { summary: "ssh to host1 not reachable after 48 attempts" }), run("failed"), run("failed")];
    const text = failedWakesAlert("Writer", "Team unattended", runs, "https://example.com/inbox");
    expect(text).toContain("Team unattended: the Writer failed its last 3 wakes in a row");
    expect(text).toContain("not reachable after 48 attempts");
    expect(text).toContain("https://example.com/inbox");
    expect(FAILED_WAKES_ALERT_KIND).toBe("failed-wakes");
  });
});

describe("the whole fleet", () => {
  it("five failed wakes in a row across personas raise one alarm, at the fifth only", () => {
    const f = (a: string) => run("failed", { assignmentId: a });
    expect(fleetStreak([f("a"), f("b"), f("c"), f("a"), run("progressed")])).toBeUndefined(); // four
    const s = fleetStreak([f("a"), f("b"), f("c"), f("a"), f("d"), run("progressed")]);
    expect(s?.personas).toBe(4);
    expect(fleetAlert(s!, "https://example.com/inbox")).toContain("No agent can start: the last 5 wakes, of 4 personas, all failed");
    expect(fleetStreak([f("a"), f("b"), f("c"), f("a"), f("d"), f("e")])).toBeUndefined(); // the sixth: already told
    expect(fleetStreak([run("monitoring"), f("b"), f("c"), f("a"), f("d"), f("e")])).toBeUndefined(); // a wake worked
  });
});
