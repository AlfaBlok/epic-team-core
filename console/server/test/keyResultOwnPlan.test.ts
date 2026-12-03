import { describe, expect, it } from "vitest";
import { parseWheelPlan } from "../src/wheelPlan.js";

/**
 * The owner: "If I re-- need to rename it, if I create 10, 10 times more, it's just an entry on
 * the database" and "each key result needs to have ... a sub-plan ... train line stations". Each key result holds its own
 * plan (its stations in order), so renaming, adding or reordering key results never moves a plan onto another one.
 */
const kr = (label: string, how: string) => ({
  id: label.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
  label,
  plan: { how, stations: [{ do: `First station of ${label}`, owner: "build", by: "2026-12-10" }, { do: "Second station", owner: "build", by: "2026-12-11", done: true }], greenWhen: "its check reads yes", ifStuck: "one ask" },
});

describe("each key result holds its own plan", () => {
  it("reads each key result's stations under it", () => {
    const p = parseWheelPlan("x", JSON.stringify({ plan: { line: "one line" }, keyResults: [kr("A is live", "approach A"), kr("B is live", "approach B")] }));
    expect(p.present).toBe(true);
    expect(p.keyResults.map((k) => [k.kr, k.how])).toEqual([[1, "approach A"], [2, "approach B"]]);
    expect(p.keyResults[0].steps[0].do).toBe("First station of A is live");
    expect(p.keyResults[0].steps[1].done).toBe(true);
  });

  it("keeps each plan on its key result when they are reordered, renamed or ten are added", () => {
    const a = kr("A is live", "approach A"), b = kr("B is live", "approach B");
    const ten = Array.from({ length: 10 }, (_, i) => kr(`Test ${i + 1} is green`, `approach ${i + 1}`));
    const p = parseWheelPlan("x", JSON.stringify({ plan: { line: "l" }, keyResults: [{ ...b, label: "B is fully live" }, a, ...ten] }));
    expect(p.keyResults).toHaveLength(12);
    expect(p.keyResults[0].how).toBe("approach B");
    expect(p.keyResults[1].how).toBe("approach A");
    expect(p.keyResults[11].how).toBe("approach 10");
  });

  it("ignores old place-numbered sections once the key results hold their own", () => {
    const p = parseWheelPlan("x", JSON.stringify({ plan: { keyResults: [{ kr: 1, how: "old" }] }, keyResults: [kr("A is live", "new")] }));
    expect(p.keyResults).toHaveLength(1);
    expect(p.keyResults[0].how).toBe("new");
  });

  it("still reads a file not yet moved", () => {
    const p = parseWheelPlan("x", JSON.stringify({ plan: { keyResults: [{ kr: 1, how: "old way", steps: [{ do: "a step here", owner: "x", by: "2026-12-01" }] }] }, keyResults: [{ label: "A" }] }));
    expect(p.keyResults[0].how).toBe("old way");
  });
});
