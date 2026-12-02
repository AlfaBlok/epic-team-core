import { describe, expect, it } from "vitest";
import { createRunStartWatch, runStartAlert } from "../src/cycle/runStartWatch.js";
import type { RunStartCheck } from "../src/t3/remoteHost.js";

/** the start a wake makes, tried dry every few minutes; 2 fails in a row alarm once per episode. */
function watch(results: RunStartCheck[], over: { realarmMs?: number } = {}) {
  let t = Date.parse("2026-12-02T01:00:00Z");
  const alerts: string[] = [];
  const logs: string[] = [];
  const w = createRunStartWatch({
    check: async () => {
      const r = results.shift();
      if (!r) throw new Error("no more results");
      return r;
    },
    alert: (text) => void alerts.push(text),
    log: (m) => void logs.push(m),
    link: "https://team/api/health",
    now: () => t,
    ...over,
  });
  // every check 5 min after the last, like the console's timer
  const tick = () => ((t += 5 * 60_000), w.tick());
  return { w: { ...w, tick }, alerts, logs };
}
const ok: RunStartCheck = { ok: true, detail: "the T3 answers; a start would finish", t3: true, would: "ready" };
const stale: RunStartCheck = { ok: false, detail: "coding start would fail: a start left unfinished (3 min, create) needs root on 1.2.3.4, which this host holds no key for: every start fails until it is cleared", t3: true, would: "provision" };

describe("run start watch", () => {
  it("a healthy start stays ok and sends nothing", async () => {
    const { w, alerts } = watch([ok, ok]);
    expect(w.health().state).toBe("pending");
    await w.tick();
    await w.tick();
    expect(w.health()).toMatchObject({ state: "ok", t3: true, would: "ready" });
    expect(alerts).toEqual([]);
  });

  it("the stale-marker class: a stale start marker alarms at the second failed check, once per episode", async () => {
    const { w, alerts } = watch([stale, stale, stale, stale]);
    await w.tick();
    expect(w.health()).toMatchObject({ state: "fail", fails: 1 });
    expect(alerts).toEqual([]); // one blip is not an alarm
    await w.tick();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatch(/^Runs cannot start: the console's start check failed 2 times in a row/);
    expect(alerts[0]).toContain("needs root");
    await w.tick();
    await w.tick();
    expect(alerts).toHaveLength(1);
    expect(w.health()).toMatchObject({ state: "fail", fails: 4, would: "provision" });
    expect(w.health().alarmedAt).toBeTruthy();
  });

  it("a long episode alarms again after the re-alarm gap; a working start ends it", async () => {
    const { w, alerts, logs } = watch([stale, stale, stale, stale, stale, ok, stale, stale], { realarmMs: 15 * 60_000 });
    for (let i = 0; i < 4; i++) await w.tick();
    expect(alerts).toHaveLength(1); // the 2nd check; the 4th is only 10 min later
    await w.tick();
    expect(alerts).toHaveLength(2); // the 5th, 15 min after the first alarm
    await w.tick();
    expect(w.health().state).toBe("ok");
    expect(logs.some((l) => l.includes("runs can start again"))).toBe(true);
    await w.tick();
    await w.tick();
    expect(alerts).toHaveLength(3); // a new episode alarms at its own second fail
  });

  it("a skipped check (a real start runs) changes nothing; a throwing check counts as a fail", async () => {
    const { w, alerts } = watch([ok, { ok: true, skipped: true, detail: "a start runs now" }]);
    await w.tick();
    await w.tick();
    expect(w.health().state).toBe("ok");
    await w.tick(); // results ran out: check throws
    await w.tick();
    expect(w.health()).toMatchObject({ state: "fail", fails: 2 });
    expect(alerts[0]).toContain("the check itself failed");
  });

  it("an unsent alarm is tried again at the next fail", async () => {
    let tries = 0;
    let t = 0;
    const w = createRunStartWatch({ check: async () => stale, alert: () => (++tries, false), log: () => undefined, now: () => (t += 1000) });
    await w.tick();
    await w.tick();
    await w.tick();
    expect(tries).toBe(2);
    expect(w.health().alarmedAt).toBeUndefined();
  });

  it("the alarm text names the start, the time and the link", () => {
    expect(runStartAlert({ state: "fail", fails: 2, since: "2026-12-02T01:05:00.000Z", detail: "x" }, "L")).toBe(
      "Runs cannot start: the console's start check failed 2 times in a row (since 2026-12-02T01:05Z). x\nThe team is on it: L",
    );
  });
});
