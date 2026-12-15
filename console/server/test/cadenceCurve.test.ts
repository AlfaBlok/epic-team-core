import { describe, expect, it } from "vitest";
import { CADENCE_CURVE, DEFAULT_EFFORT, cadenceForRank, effortOf, parseEffort, scaleCadence } from "../src/pursuits.js";
import { queueOrder } from "../src/cycle/workQueue.js";

/**
 * Wake cadence follows priority. His WhatsApp 23 Nov 15:25Z (Log/2026-11-24.md#^e-8b9fa2): "if something is
 * priority 10, we don't need anybody waking up every two hours. It can wake up once a day and maybe you can define a
 * curve of priority and cadence" and "if something is priority one, it should get a special treatment in the computation queue".
 */
const twoHours = { type: "interval" as const, everyMinutes: 120 };

describe("the priority-cadence curve", () => {
  it("rank 1 gets the shortest interval, rank 10 and rank 15 wake once a day", () => {
    const all = Array.from({ length: 30 }, (_, i) => cadenceForRank(i + 1));
    expect(cadenceForRank(1)).toBe(Math.min(...all));
    expect(cadenceForRank(1)).toBe(120);
    expect(cadenceForRank(5)).toBe(360);
    expect(cadenceForRank(10)).toBe(1440);
    expect(cadenceForRank(15)).toBe(1440);
    expect(cadenceForRank(5000)).toBe(1440); // past every step: the last one
    for (let i = 1; i < all.length; i++) expect(all[i]).toBeGreaterThanOrEqual(all[i - 1]); // never faster as the rank drops
  });

  it("the effort of a rank carries its interval, and a 2 h cadence follows it", () => {
    const top = effortOf(1, false, DEFAULT_EFFORT);
    const low = effortOf(15, false, DEFAULT_EFFORT);
    expect(top.everyMinutes).toBe(120);
    expect(low.everyMinutes).toBe(1440);
    expect(low.words).toMatch(/^Wakes once a day/);
    expect(scaleCadence(twoHours, top, 15)).toEqual({ type: "interval", everyMinutes: 120 });
    expect(scaleCadence(twoHours, low, 15)).toEqual({ type: "interval", everyMinutes: 1440 });
    expect(scaleCadence({ type: "interval", everyMinutes: 30 }, top, 15)).toEqual({ type: "interval", everyMinutes: 120 });
    const fixed = { type: "fixed_time" as const, timeOfDay: "09:00", weekdays: [1] };
    expect(scaleCadence(fixed, low, 15)).toBe(fixed); // a fixed time stays
    expect(effortOf(null, true, DEFAULT_EFFORT).everyMinutes).toBeUndefined(); // parked: no wakes at all
  });

  it("docs/pursuits.json may set its own curve; none or a bad one keeps the default", () => {
    expect(parseEffort({}).curve).toEqual(CADENCE_CURVE);
    expect(parseEffort({ curve: [{ upToRank: "x" }] }).curve).toEqual(CADENCE_CURVE);
    const own = parseEffort({ curve: [{ upToRank: 5, everyMinutes: 720 }, { upToRank: 1, everyMinutes: 60 }] });
    expect(own.curve).toEqual([{ upToRank: 1, everyMinutes: 60 }, { upToRank: 5, everyMinutes: 720 }]);
    expect(effortOf(3, false, own).everyMinutes).toBe(720);
  });

  it("the worker queue puts the higher objective's run first", () => {
    const since = new Date().toISOString();
    const order = queueOrder(
      [
        { id: "rank15", objective: 14, since },
        { id: "none", since },
        { id: "rank1", objective: 0, since },
        { id: "rank5", objective: 4, since },
      ],
      Date.now(),
    ).map((q) => q.id);
    expect(order).toEqual(["rank1", "rank5", "rank15", "none"]);
  });
});
