import { describe, expect, it } from "vitest";
import { buildWakePrompt, instructionsSection, isUrgentNote } from "../src/wakePrompt.js";

// an urgent note's wake tells the persona that can reach the owner's phone to answer there first, before mail and inbox.

const RULE = "URGENT: his phone first. Send it on WhatsApp BEFORE mail or inbox.";
const persona = { name: "Delivery Manager", remit: "r", skills: ["whatsapp-notify"] };
const milestone = { title: "Travel", repo: "example/travel", path: "docs/travel.md", owner: "Sam" };

describe("urgent answers go to the owner's phone first", () => {
  it("an URGENT note is urgent; an ordinary note or a lower-case mention far down is not", () => {
    expect(isUrgentNote("URGENT, NOW, Sam on the move: my train is late")).toBe(true);
    expect(isUrgentNote("  URGENT: please message Sam")).toBe(true);
    expect(isUrgentNote("Please look at the train times when you can")).toBe(false);
    expect(isUrgentNote("not urgent at all")).toBe(false);
  });

  it("the urgent note's section carries the phone-first line right under his words, before anything else", () => {
    const s = instructionsSection("URGENT, NOW: which train do I take?", "Sam", RULE);
    expect(s.indexOf(RULE)).toBeGreaterThan(s.indexOf("which train"));
    expect(s.indexOf(RULE)).toBeLessThan(s.indexOf("These apply to this wake only"));
    expect(instructionsSection("look at the trains", "Sam", RULE)).not.toContain(RULE);
    expect(instructionsSection("URGENT: trains", "Sam")).not.toContain("his phone first");
  });

  it("the whole wake prompt opens with the note and the phone-first line when the host gives one", () => {
    const p = buildWakePrompt(persona, milestone, undefined, "URGENT, NOW: which train?", "Sam", undefined, undefined, {}, undefined, undefined, false, RULE);
    expect(p.indexOf(RULE)).toBeGreaterThan(-1);
    expect(p.indexOf(RULE)).toBeLessThan(p.indexOf("## Your remit"));
    expect(buildWakePrompt(persona, milestone, undefined, "which train?", "Sam", undefined, undefined, {}, undefined, undefined, false, RULE)).not.toContain(RULE);
  });
});
