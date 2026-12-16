import { describe, expect, it } from "vitest";
import { isDeliveryManager, isObjectiveManager } from "../src/inbox/asks.js";
import { buildWakePrompt, deliverySection } from "../src/wakePrompt.js";

// blueprint step 8 (R21): the objective manager is its own persona; it owns key results and plan,
// never starts a worker; the Delivery Manager under it only delivers.
const milestone = { title: "Alignment", repo: "/srv/x/team", path: "docs/spines/root.md", owner: "Sam" };
const om = { name: "Objective manager", remit: "Own the key results and the plan.", skills: [], mayWrite: true };
const dm = { name: "Delivery Manager", remit: "Start workers.", skills: [], mayWrite: true };
const write = { writeEnabled: true, writeScope: "repo" };

describe("objective manager persona", () => {
  it("is told apart from the Delivery Manager by name", () => {
    expect(isObjectiveManager("Objective manager")).toBe(true);
    expect(isObjectiveManager("Delivery Manager")).toBe(false);
    expect(isDeliveryManager("Objective manager")).toBe(false);
  });

  it("wakes with its own steps: key results first, tickets ready, never a worker", () => {
    const p = buildWakePrompt(om, milestone, { ...write, objective: "alignment" });
    expect(p).toContain("kr_orphans.py --objective alignment");
    expect(p).toContain("kr_next.py --objective alignment --record");
    expect(p).toContain("Can we take it now?");
    expect(p).toContain("investigate it once");
    // root L-103: a blocker on record never ends the question while nothing moves the key result
    expect(p).not.toContain("do not investigate it again");
    expect(p).toContain("A blocker on record explains a wait, it never moves the key result");
    // root L-103 ("is there anything I can dispatch"): it starts the worker of the step it builds, the same wake
    expect(p).not.toContain("Never start a worker yourself");
    expect(p).toContain("start its worker the same wake");
    expect(p).not.toContain("write and start its plan ticket");
  });

  it("leaves the Delivery Manager delivery when its manager is on, and the life cycle on every wake", () => {
    const on = buildWakePrompt(dm, milestone, { ...write, objective: "alignment", managerOn: true });
    expect(on).toContain("kr_orphans.py --objective alignment"); // a stalled key result never waits for the manager's daily wake
    const off = buildWakePrompt(dm, milestone, { ...write, objective: "alignment" });
    expect(off).toContain("kr_orphans.py --objective alignment");
    const s = deliverySection("alignment", { name: "Alignment", epics: ["team: docs/spines/epic-105-alignment.md"] });
    expect(s).toContain("its Objective manager owns it");
    expect(s).toContain("never write a key result");
    expect(s).toMatch(/STALLED[\s\S]*moves in THIS wake/);
  });
});
