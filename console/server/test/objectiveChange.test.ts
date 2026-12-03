import { describe, expect, it } from "vitest";
import { CHANGE_TOOLS, changeRule, createObjectiveChanges, type ChangeRunner } from "../src/voice/objectiveChange.js";

// a call changes his objectives, read back first, written only on his yes, the objective manager its own only.
describe("objective changes on a call", () => {
  const fake = () => {
    const runs: { cmd: string; change: Record<string, unknown> }[] = [];
    const run: ChangeRunner = async (cmd, change) => {
      runs.push({ cmd, change });
      if (change.kind === "bogus") return { ok: false, reason: "unknown change 'bogus'" };
      return cmd === "plan" ? { ok: true, readBack: "I'll rename the key result A to B. Shall I?" } : { ok: true, id: "oc_1", commit: "abc1234" };
    };
    return { runs, run };
  };

  it("proposes with his words and the call's scope, then writes only on confirm", async () => {
    const f = fake();
    let wrote = 0;
    const c = createObjectiveChanges({ run: f.run, wrote: () => wrote++ });
    const r = await c.handle("call_1", "propose_objective_change", { kind: "rename_key_result", objective: "Acme", key_result: "A", to: "B", words: "rename A to B" }, { scope: "acme-live", by: "Objective manager of Acme: Get to MVP" });
    expect(r).toContain("I'll rename the key result A to B. Shall I?");
    expect(f.runs).toHaveLength(1);
    expect(f.runs[0]).toMatchObject({ cmd: "plan", change: { scope: "acme-live", words: "rename A to B", callId: "call_1" } });
    expect(wrote).toBe(0);
    const id = /Change id (\S+)\./.exec(r)![1];
    const w = await c.handle("call_1", "confirm_objective_change", { change_id: id, yes_words: "yes, do it" }, { scope: "acme-live", by: "x" });
    expect(w).toMatch(/^Written \(commit abc1234\)/);
    expect(f.runs[1]).toMatchObject({ cmd: "apply", change: { yes: "yes, do it", to: "B" } });
    expect(wrote).toBe(1);
    // the same id cannot be written twice
    expect(await c.handle("call_1", "confirm_objective_change", { change_id: id, yes_words: "yes" }, { by: "x" })).toMatch(/No change waits/);
  });

  it("refuses a confirm from another call and passes the writer's refusal on", async () => {
    const f = fake();
    const c = createObjectiveChanges({ run: f.run });
    const r = await c.handle("call_1", "propose_objective_change", { kind: "rename_key_result", objective: "Acme", words: "w" }, { by: "x" });
    const id = /Change id (\S+)\./.exec(r)![1];
    expect(await c.handle("call_2", "confirm_objective_change", { change_id: id, yes_words: "yes" }, { by: "x" })).toMatch(/No change waits/);
    expect(await c.handle("call_1", "propose_objective_change", { kind: "bogus", objective: "Acme", words: "w" }, { by: "x" })).toMatch(/^Not possible as said: unknown change/);
  });

  it("sends his words heard on the call to the writer and, refused, asks him instead of passing it to the desk", async () => {
    const f = fake();
    const c = createObjectiveChanges({ run: f.run });
    await c.handle("call_3", "propose_objective_change", { kind: "add_key_result", objective: "Kernel", to: "The blueprint is stable", words: "a stable design", heard: "what's the blueprint of the machine" }, { by: "x" });
    expect(f.runs[0].change).toMatchObject({ words: "a stable design", heard: "what's the blueprint of the machine" });
    const r = await c.handle("call_3", "propose_objective_change", { kind: "bogus", objective: "Kernel", words: "w" }, { by: "x" });
    expect(r).toMatch(/Do not pass it to the desk/);
    expect(r).toMatch(/Ask him now/);
  });

  it("gives both presets the two tools and a rule that never passes a change as a note", () => {
    expect(CHANGE_TOOLS.map((t) => t.name)).toEqual(["propose_objective_change", "confirm_objective_change"]);
    expect(changeRule({ objective: "Acme: Get to MVP" })).toContain("Team desk manager's");
    expect(changeRule()).toContain("Never pass a change of his objectives to the desk as a note");
  });
  it("creates a new objective through the same writer: add_objective with its key results", async () => {
    const f = fake();
    const c = createObjectiveChanges({ run: f.run });
    await c.handle("call_9", "propose_objective_change", { kind: "add_objective", objective: "Acme", to: "Acme: Sell bikes online", key_results: ["Ten bikes are sold", ""], words: "a new objective, sell bikes online, ten bikes are sold" }, { by: "Team desk manager" });
    expect(f.runs[0]).toMatchObject({ cmd: "plan", change: { kind: "add_objective", to: "Acme: Sell bikes online", keyResults: ["Ten bikes are sold"] } });
    const kinds = (CHANGE_TOOLS[0].parameters.properties.kind as { description: string }).description;
    expect(kinds).toContain("add_objective");
  });
});

// after switch_to the change tools carry the powers of who now holds the line.
describe("who holds the line after a handover", () => {
  it("gives the Team desk manager its powers on an objective call, and a passed desk call its objective's scope", async () => {
    const { createLineHolders } = await import("../src/voice/objectiveChange.js");
    const h = createLineHolders();
    const own = { scope: "test-shop", by: "Objective manager of Test: Get the test shop to MVP" };
    expect(h.as("call_1", own)).toEqual(own);
    h.set("call_1", { by: "Team desk manager" });
    expect(h.as("call_1", own)).toEqual({ by: "Team desk manager" });
    expect(h.as("call_2", { by: "Team desk manager" })).toEqual({ by: "Team desk manager" });
    h.set("call_2", { scope: "test-launch", by: "Objective manager of Test: Launch the test shop" });
    expect(h.as("call_2", { by: "Team desk manager" }).scope).toBe("test-launch");
    h.clear("call_1");
    expect(h.as("call_1", own)).toEqual(own);
  });

  it("writes a move unscoped once the Team desk manager holds the line", async () => {
    const runs: Record<string, unknown>[] = [];
    const c = createObjectiveChanges({ run: async (cmd, change) => (runs.push(change), cmd === "plan" ? (change.scope && change.kind === "move_key_result" ? { ok: false, reason: "the Team desk manager does it" } : { ok: true, readBack: "I'll move it. Shall I?" }) : { ok: true, id: "oc_2", commit: "def5678" }) });
    const { createLineHolders } = await import("../src/voice/objectiveChange.js");
    const h = createLineHolders();
    const own = { scope: "test-shop", by: "Objective manager of Test" };
    const args = { kind: "move_key_result", objective: "Test: Get the test shop to MVP", key_result: "The TEST checkout answers every order", to: "Test: Launch the test shop", words: "move it" };
    expect(await c.handle("call_9", "propose_objective_change", args, h.as("call_9", own))).toMatch(/^Not possible as said: the Team desk manager does it/);
    h.set("call_9", { by: "Team desk manager" });
    const r = await c.handle("call_9", "propose_objective_change", args, h.as("call_9", own));
    expect(runs[1]).not.toHaveProperty("scope");
    expect(runs[1]).toMatchObject({ by: "Team desk manager" });
    const id = /Change id (\S+)\./.exec(r)![1];
    expect(await c.handle("call_9", "confirm_objective_change", { change_id: id, yes_words: "yes" }, h.as("call_9", own))).toMatch(/^Written \(commit def5678\)/);
  });
});

// the social product's New objective screen makes an objective through the same writer, in the same shape.
describe("the New objective screen", () => {
  it("sends a typed objective to the one writer as add_objective, his press on Create as his yes", async () => {
    const { screenObjectives } = await import("../src/voice/objectiveChange.js");
    const runs: { cmd: string; change: Record<string, unknown> }[] = [];
    let wrote = 0;
    const s = screenObjectives({
      run: async (cmd, change) => (runs.push({ cmd, change }), cmd === "plan" ? { ok: true, readBack: "I'll add the objective SocialApp: Get 5 testers to your list. Shall I?", objective: "socialapp-get-5-testers", objectiveName: "SocialApp: Get 5 testers" } : { ok: true, id: "oc_1", objective: "socialapp-get-5-testers", objectiveName: "SocialApp: Get 5 testers", commit: "abc" }),
      wrote: () => wrote++,
      owner: () => "Sam",
      product: () => "SocialApp",
      now: () => new Date("2026-12-03T12:00:00Z"),
    });
    const p = await s.preview({ name: "Get 5 testers", keyResults: ["- 5 testers use it every week", " "] });
    expect(p).toMatchObject({ ok: true, objective: "socialapp-get-5-testers" });
    expect(runs[0]).toMatchObject({ cmd: "plan", change: { kind: "add_objective", objective: "SocialApp", to: "SocialApp: Get 5 testers", keyResults: ["5 testers use it every week"], by: "Sam on the SocialApp New objective screen" } });
    // his own typed words are the words the writer checks the name and key results against
    expect(String(runs[0].change.words)).toContain("Get 5 testers");
    expect(String(runs[0].change.words)).toContain("5 testers use it every week");
    expect(runs[0].change.yes).toBeUndefined();
    expect(wrote).toBe(0);
    const c = await s.create({ name: "Get 5 testers", keyResults: ["5 testers use it every week"] });
    expect(c).toMatchObject({ ok: true, objective: "socialapp-get-5-testers", commit: "abc" });
    expect(runs[1]).toMatchObject({ cmd: "apply", change: { kind: "add_objective", yes: "Yes, create it" } });
    expect(wrote).toBe(1);
  });

  it("keeps another product he names, and refuses without a name or a key result, before the writer runs", async () => {
    const { screenChange, screenObjectives } = await import("../src/voice/objectiveChange.js");
    expect(screenChange({ name: "EpicTeam: Ship the box", keyResults: "One box runs\n" }, { owner: "Sam", product: "SocialApp", at: "x" })).toMatchObject({ to: "EpicTeam: Ship the box", objective: "EpicTeam", keyResults: ["One box runs"] });
    let ran = 0;
    const s = screenObjectives({ run: async () => (ran++, { ok: false, reason: "no" }), owner: () => "Sam", product: () => "SocialApp" });
    expect(await s.preview({ name: "", keyResults: ["x"] })).toMatchObject({ ok: false, reason: expect.stringMatching(/name is missing/) });
    expect(await s.create({ name: "Get 5 testers", keyResults: [] })).toMatchObject({ ok: false, reason: expect.stringMatching(/at least one key result/) });
    expect(ran).toBe(0);
    // the writer's refusal is passed on, nothing re-read
    expect(await s.preview({ name: "Get 5 testers", keyResults: ["x y"] })).toEqual({ ok: false, reason: "no" });
  });
});
