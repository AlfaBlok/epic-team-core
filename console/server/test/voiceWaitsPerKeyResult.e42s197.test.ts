import { describe, expect, it } from "vitest";
import { ownerName } from "../src/identity.js";
import { objectiveCards } from "../src/objectives.js";
import { briefingRule, objectiveStep, objectiveText } from "../src/voice/inbox.js";
import { coachInstructions, coachKnows } from "../src/voice/coach.js";

/**
 * His call 13 Dec (call_2c5010c8): "I want to understand why the whole operation was blocked on something that
 * required me". On call_1a3080f1 and call_2c5010c8 the voice said his weekly objectives-list yes held the
 * blueprint key result: it read the objective's one "not moved today: waits on <owner>: E907-A1" line as that key result's
 * blocker. The data below is what the call had for Kernel: Keep clear priorities (voice_calls.objectives, call_1a3080f1).
 */
const t = (code: string, state = "red") => ({ code, kind: "ticket", state });
const body = {
  nodes: [
    {
      id: "kernel-keep-clear-priorities",
      kind: "pursuit",
      name: "Kernel: Keep clear priorities",
      headline: "Kernel: Keep clear priorities",
      greens: 0,
      total: 4,
      rank: 1,
      idle: { idle: false, reason: `waits on ${ownerName()}: E907-A1` },
      keyResults: [
        { label: "The core engine is stabilized", state: "unknown", value: "I don't know", work: [t("E907-S6", "green")] },
        { label: "Everything the blueprint says runs live", state: "red", value: "26", target: "0 gaps", work: [t("E907-S1"), t("E907-A2"), t("E907-S2"), t("E907-S3", "amber"), t("E907-S4", "amber"), t("E907-S5", "green")] },
        { label: "The entire list of objectives makes sense", state: "red", value: "no yes this week", work: [t("E907-S7", "green"), t("E907-A1")] },
        { label: "The list of objectives is ordered in the correct sense", state: "red", value: "no yes this week", work: [t("E907-S7", "green"), t("E907-A1")] },
      ],
    },
  ],
  progress: { sets: { "kernel-keep-clear-priorities": { today: 0, week: 0 } } },
};

describe("the call voice says what waits on him per key result ", () => {
  const cards = objectiveCards(body as never);
  const kernel = cards[0];
  const blueprint = kernel.keyResults.find((k) => k.label.startsWith("Everything the blueprint"))!;

  it("the ask sits only on the key results whose work names it", () => {
    expect(blueprint.waits).toBeUndefined();
    expect(kernel.keyResults.filter((k) => k.waits?.includes("E907-A1")).map((k) => k.label)).toEqual([
      "The entire list of objectives makes sense",
      "The list of objectives is ordered in the correct sense",
    ]);
    expect(kernel.stands).toContain(`waits on ${ownerName()}: E907-A1, only for "The entire list of objectives makes sense" and "The list of objectives is ordered in the correct sense"`);
    expect(kernel.stands).toContain("every other key result waits on nothing of his");
  });

  it("read_objective's text says the blueprint key result waits on nothing of his", () => {
    const step = objectiveStep(cards, 0, "read_objective", { number: 1 });
    const line = step.objective!.split("\n").find((l) => l.startsWith("- Everything the blueprint"))!;
    expect(line).toMatch(new RegExp(`waits on nothing of ${ownerName()}'s$`));
    expect(line).not.toContain("E907-A1");
    expect(objectiveText(kernel, 1, 1)).toMatch(new RegExp(`- The entire list of objectives makes sense .*; waits on ${ownerName()}: E907-A1$`, "m"));
  });

  it("the briefed list no longer calls the objective's line a blocker, and both rules say where a wait is read", () => {
    const knows = coachKnows(cards);
    expect(knows).not.toContain("Blocker or next step");
    expect(knows).toMatch(/Everything the blueprint says runs live \(red, now 26, target 0 gaps\); waits on nothing of/);
    for (const rule of [coachInstructions(), briefingRule(1)]) expect(rule).toContain(`say a key result waits on him only when its own line says "waits on ${ownerName()}"`);
  });

  it("a reason that waits on nobody adds nothing", () => {
    const moving = objectiveCards({ ...body, nodes: [{ ...body.nodes[0], idle: { idle: false, reason: "moving: worker on E907-S4" } }] } as never)[0];
    expect(moving.stands).toBe("not moved today: moving: worker on E907-S4");
    expect(moving.keyResults.every((k) => !k.waits)).toBe(true);
  });
});
