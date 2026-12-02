import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { coachInstructions, coachKnows, OKR_PRACTICE, PRIORITY_RULE } from "../src/voice/coach.js";
import { CHAPTERS_RULE, deskChapters } from "../src/voice/callChapters.js";
import { boardOpening, HELD } from "../src/voice/prepared.js";
import type { ObjectiveCard } from "../src/voice/inbox.js";

// his call call_f096e9a9 (29 Nov): the Team desk manager proposed to keep four objectives and park the rest,
// misread autopilot, named the reddest instead of his top five, and said "Chapters aren't on my board".
const card = (id: string, name: string, light = "red", krs = 2): ObjectiveCard => ({
  id,
  name,
  light,
  krs: `0 of ${krs} key results green`,
  keyResults: Array.from({ length: krs }, (_, i) => ({ label: `KR ${i + 1}`, state: "red" })),
  stands: "",
});
const LIST = [
  card("buy-house", "House: Buy a house", "red", 6),
  card("epic-leads-test-clinic-1", "Epic Leads: Run Test Clinic 1", "red", 3),
  card("voice-clinic", "Voice: Get to MVP", "amber", 9),
  card("epicteam-multitenant", "EpicTeam: Get to MVP", "amber", 32),
  card("one-engine", "Kernel: Run every product on one engine", "green", 8),
  card("notes-live", "Notes: Get to MVP", "red", 10),
];

describe("the Team desk manager reads priorities as attention, autopilot as working, his top five and chapters", () => {
  it("1. priorities are more or less attention, never parking for focus", () => {
    const i = coachInstructions();
    expect(i).toContain("some we get more attention and some we give less");
    expect(PRIORITY_RULE).toMatch(/never propose parking, dropping or pausing an objective for focus/);
    expect(OKR_PRACTICE).not.toMatch(/park or put on autopilot/);
    expect(i).not.toMatch(/propose which few to focus on and which to park/);
    expect(i).toMatch(/Park an objective only when he himself says park/);
  });

  it("2. autopilot means the product is working", () => {
    expect(coachInstructions()).toContain('"means basically that the work, the product is working"');
    expect(PRIORITY_RULE).toMatch(/never a way to set one aside or give it less attention/);
  });

  it("3. his top five are named from his list, in his order, by full name", () => {
    const k = coachKnows(LIST);
    expect(k).toContain("His top 5, in his order (his priorities: these get the most attention, the rest less, none parked): 1. House: Buy a house; 2. Epic Leads: Run Test Clinic 1; 3. Voice: Get to MVP; 4. EpicTeam: Get to MVP; 5. Kernel: Run every product on one engine.");
    expect(k.split("His top 5")[1].split("\n")[0]).not.toContain("Notes");
    const o = boardOpening(LIST, "Team desk manager", "Marcus").split(HELD)[1];
    expect(o).toContain("His top 5, in his order: House: Buy a house, Epic Leads: Run Test Clinic 1, Voice: Get to MVP, EpicTeam: Get to MVP and Kernel: Run every product on one engine");
    expect(o).not.toMatch(/reddest/);
    expect(coachInstructions()).toMatch(/never the short goal alone/);
  });

  it("4. every objective's chapters are on the desk's brief, filled or empty, and a product with none is a gap", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "e84s100-"));
    fs.mkdirSync(path.join(home, "docs", "totems"), { recursive: true });
    const tabs = ["Key results", "Blueprint", "Plan", "Inbox", "Chat", "Board", "Context"].map((label) => ({ label, holds: `what ${label} holds` }));
    fs.writeFileSync(path.join(home, "docs", "totems", "epicteam.json"), JSON.stringify({ product: "epicteam", name: "EpicTeam", objectives: ["epicteam-multitenant"], wheel: { tabs } }));
    fs.writeFileSync(path.join(home, "docs", "totems", "epic-leads.json"), JSON.stringify({ product: "epic-leads", name: "Epic Leads", objectives: ["epic-leads-test-clinic-1"], wheel: { tabs: tabs.filter((t) => t.label !== "Blueprint") } }));
    const filled = (o: { id: string }, chapter: string) => (chapter === "Key results" ? "3 key results" : o.id === "epicteam-multitenant" && chapter === "Plan" ? "written" : undefined);
    const ch = deskChapters(home, LIST, filled);
    expect(ch).toContain("EpicTeam objectives have 7 chapters: Key results (what Key results holds); Blueprint (what Blueprint holds)");
    expect(ch).toContain("4. EpicTeam: Get to MVP (EpicTeam's 7 chapters): Key results: 3 key results, Blueprint: empty, Plan: written, Context: empty (2 of 4 of its own empty).");
    expect(ch).toContain("2. Epic Leads: Run Test Clinic 1 (Epic Leads's 6 chapters): Key results: 3 key results, Plan: empty, Context: empty (2 of 3 of its own empty).");
    expect(ch).toContain("1. House: Buy a house: no chapter list yet (its product has none written): a gap.");
    const k = coachKnows(LIST, ch);
    expect(k).toContain("# Chapters of every objective");
    expect(coachInstructions()).toContain(CHAPTERS_RULE);
    expect(CHAPTERS_RULE).toMatch(/never say chapters are not on your board/);
    fs.rmSync(home, { recursive: true, force: true });
  });
});
