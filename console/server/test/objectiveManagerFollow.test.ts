import { describe, expect, it } from "vitest";
import { followPlan, freeSlot } from "../src/objectiveManagerFollow.js";

// R21: the owner's choice, "Yes: keep it, on whenever you switch an objective on".
const personas = [
  { id: "pe_dm", name: "Delivery Manager" },
  { id: "pe_om", name: "Objective manager" },
];
const daily = (t: string) => ({ type: "fixed_time" as const, timeOfDay: t, weekdays: [0, 1, 2, 3, 4, 5, 6] });
const dm = (id: string, objective: string, enabled: boolean) => ({ id, personaId: "pe_dm", milestoneId: "ms_1", enabled, objective, cadence: { type: "interval" as const, everyMinutes: 240 } });
const om = (id: string, objective: string, enabled: boolean, t = "07:00") => ({ id, personaId: "pe_om", milestoneId: "ms_1", enabled, objective, cadence: daily(t) });

describe("the objective manager follows his switch on its objective", () => {
  it("comes on when he switches the objective's Delivery Manager on", () => {
    const from = dm("as_dm", "family", true);
    expect(followPlan("family", true, [from, om("as_om", "family", false)], personas, from)).toEqual({ kind: "enable", id: "as_om" });
  });

  it("comes on when he switches the objective itself on", () => {
    expect(followPlan("family", true, [dm("as_dm", "family", false), om("as_om", "family", false)], personas)).toEqual({ kind: "enable", id: "as_om" });
  });

  it("is made, on and daily at a free slot, for an objective that has none", () => {
    const from = dm("as_dm", "youtube-video", true);
    const step = followPlan("youtube-video", true, [from, om("as_k", "kernel", true, "07:00"), om("as_f", "family", false, "07:03")], personas, from);
    expect(step).toEqual({ kind: "create", personaId: "pe_om", milestoneId: "ms_1", objective: "youtube-video", cadence: daily("07:06") });
  });

  it("goes off with the objective, and stays on while another Delivery Manager of it is on", () => {
    expect(followPlan("family", false, [om("as_om", "family", true)], personas)).toEqual({ kind: "disable", id: "as_om" });
    const from = dm("as_dm", "family", false);
    expect(followPlan("family", false, [from, dm("as_dm2", "family", true), om("as_om", "family", true)], personas, from)).toBeNull();
    expect(followPlan("family", false, [from, om("as_om", "family", true)], personas, from)).toEqual({ kind: "disable", id: "as_om" });
  });

  it("does nothing when already where his switch puts it", () => {
    expect(followPlan("family", true, [om("as_om", "family", true)], personas)).toBeNull();
    expect(followPlan("family", false, [om("as_om", "family", false)], personas)).toBeNull();
  });

  it("takes the first free three-minute slot from 07:00", () => {
    expect(freeSlot([])).toBe("07:00");
    expect(freeSlot(["07:00", "07:03"])).toBe("07:06");
  });
});

describe("through the console: his Delivery Manager switch", () => {
  it("switches the objective's manager on and off with it, and makes one where none is", async () => {
    const { tempApp } = await import("./helpers.js");
    const t = tempApp();
    try {
      const m = (await t.call("POST", "/api/milestones", { title: "E5", repo: "/repo", path: "tickets/E5.md", owner: "Sam" })).json;
      const d = (await t.call("POST", "/api/personas", { name: "Delivery Manager", remit: "deliver", skills: [], model: "opus" })).json;
      const o = (await t.call("POST", "/api/personas", { name: "Objective manager", remit: "own key results", skills: [], model: "opus" })).json;
      const a = (await t.call("POST", "/api/assignments", { milestoneId: m.id, personaId: d.id, cadence: { type: "interval", everyMinutes: 240 }, enabled: false, objective: "family" })).json;
      const omOf = async () => ((await t.call("GET", "/api/assignments")).json as any[]).filter((x) => x.personaId === o.id);
      expect(await omOf()).toEqual([]);
      await t.call("PATCH", `/api/assignments/${a.id}`, { enabled: true });
      const made = await omOf();
      expect(made).toHaveLength(1);
      expect(made[0]).toMatchObject({ objective: "family", enabled: true, milestoneId: m.id, cadence: daily("07:00") });
      await t.call("PATCH", `/api/assignments/${a.id}`, { enabled: false });
      expect((await omOf())[0].enabled).toBe(false);
      await t.call("PATCH", `/api/assignments/${a.id}`, { enabled: true });
      expect(await omOf()).toHaveLength(1);
      expect((await omOf())[0].enabled).toBe(true);
    } finally {
      t.cleanup();
    }
  });
});
