import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { objectiveCards, type ObjectivesInput } from "../src/objectives.js";
import { liveOrderNow } from "../src/pursuits.js";
import { boardOpening, callCards, HELD, LIVE_OBJECTIVES_RULE } from "../src/voice/prepared.js";
import { spanishGreeting } from "../src/voice/spanish.js";
import { coachInstructions, PRIORITY_RULE } from "../src/voice/coach.js";
import { CHANGE_KINDS, changeRule } from "../src/voice/objectiveChange.js";

/**
 * His voice note vn_edf2a6fd (15 Dec): "let's coach the guy to not launch on the priority zero. Instead, just launch
 * on the top objective at this moment ... if I said something is a higher priority, next time he starts with that
 * automatically". His step note of 13:16Z: "it normally starts with the objective zero thing, and I always struggle to
 * understand what is he really talking about".
 */

const node = (id: string, name: string, rank: number, over: Record<string, unknown> = {}) => ({
  id,
  kind: "pursuit",
  name,
  rank,
  greens: 0,
  total: 1,
  keyResults: [{ label: `${name} key result`, state: "red" }],
  ...over,
});
// the scorecards as the console built them: objective zero first, as it stood until 15 Dec
const INPUT: ObjectivesInput = {
  nodes: [
    node("kernel-keep-clear-priorities", "Kernel: Keep clear priorities", 1, { umbrella: true }),
    node("buy-house", "House: Buy a house", 2),
    node("one-engine", "Kernel: Run every product on one engine", 3),
    node("epicteam-multitenant", "EpicTeam: Get to EpicTeam MVP", 4),
  ] as never,
};

function home(ids: { id: string; name: string; umbrella?: boolean; parked?: boolean; active?: boolean }[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "e10s76-"));
  fs.mkdirSync(path.join(dir, "docs"));
  fs.writeFileSync(path.join(dir, "docs", "pursuits.json"), JSON.stringify({ pursuits: ids.map((p) => ({ greenWhen: "TEST", ...p })) }, null, 2));
  return dir;
}

describe("the call opens on his number one live objective, never on objective zero", () => {
  it("a call context with objective zero present opens on his rank-1 live objective", () => {
    const cards = objectiveCards(INPUT);
    expect(cards[0]!.name).toBe("Kernel: Keep clear priorities"); // the board's cards still hold it
    expect(cards[0]!.umbrella).toBe(true);
    const o = boardOpening(callCards(cards), "Team desk manager", "Marcus");
    const [greeting, held] = o.split(HELD);
    expect(greeting).toBe(`Hi ${greeting!.split(" ")[1]!.replace(",", "")}, Marcus here, your Team desk manager. Your number one right now is House: Buy a house: start there, or what's on your mind?`);
    expect(o).not.toContain("Keep clear priorities");
    expect(held).toContain("He has 3 live objectives");
    expect(held).toContain("we start with his number one, House: Buy a house");
    // even handed the raw cards, the opener skips the umbrella
    expect(boardOpening(cards, "Team desk manager")).toContain("Your number one right now is House: Buy a house:");
  });

  it("his newest reorder opens the next call, even before the scorecards rebuild", () => {
    const dir = home([
      { id: "kernel-keep-clear-priorities", name: "Kernel: Keep clear priorities", umbrella: true },
      { id: "buy-house", name: "House: Buy a house" },
      { id: "one-engine", name: "Kernel: Run every product on one engine" },
      { id: "epicteam-multitenant", name: "EpicTeam: Get to EpicTeam MVP" },
    ]);
    const stale = objectiveCards(INPUT); // the cached scorecards: House first
    const before = boardOpening(callCards(stale, liveOrderNow(dir)), "Team desk manager");
    expect(before).toContain("Your number one right now is House: Buy a house:");
    // he says on a call "the kernel is my top one now": the writer (objective_change.py move_objective) moves it in the file
    const f = path.join(dir, "docs", "pursuits.json");
    const doc = JSON.parse(fs.readFileSync(f, "utf8"));
    const [zero, house, engine, team] = doc.pursuits;
    doc.pursuits = [zero, engine, house, team];
    fs.writeFileSync(f, JSON.stringify(doc, null, 2));
    expect(liveOrderNow(dir)).toEqual(["one-engine", "buy-house", "epicteam-multitenant"]);
    const after = boardOpening(callCards(stale, liveOrderNow(dir)), "Team desk manager");
    expect(after).toContain("Your number one right now is Kernel: Run every product on one engine:");
    expect(after).toContain("His top 3, in his order: Kernel: Run every product on one engine, House: Buy a house and EpicTeam: Get to EpicTeam MVP");
  });

  it("an objective switched off or parked since the cards were built is not the opener", () => {
    const dir = home([
      { id: "buy-house", name: "House: Buy a house", active: false },
      { id: "one-engine", name: "Kernel: Run every product on one engine", parked: true },
      { id: "epicteam-multitenant", name: "EpicTeam: Get to EpicTeam MVP" },
    ]);
    expect(boardOpening(callCards(objectiveCards(INPUT), liveOrderNow(dir)), "Team desk manager")).toContain("Your number one right now is EpicTeam: Get to EpicTeam MVP:");
    // no order read (no home): the cards keep theirs, the umbrella still left out
    expect(callCards(objectiveCards(INPUT), undefined).map((c) => c.id)).toEqual(["buy-house", "one-engine", "epicteam-multitenant"]);
  });

  it("the coach talks about the live objectives, not about itself, and moves his order on his yes", () => {
    const rule = LIVE_OBJECTIVES_RULE("House: Buy a house");
    expect(rule).toContain("his number one right now is House: Buy a house: when you lead, start there");
    expect(rule).toMatch(/Never talk about yourself, this call, the desk or how his priorities are kept/);
    expect(PRIORITY_RULE).toMatch(/kind move_objective/);
    expect(PRIORITY_RULE).toMatch(/the next call opens on his new number one, with no other approval/);
    expect(PRIORITY_RULE).not.toMatch(/if he wants a new order, relay his words to the desk/);
    expect(coachInstructions()).toMatch(/the one change you make yourself is his order/);
    expect(CHANGE_KINDS).toContain("move_objective");
    expect(changeRule()).toMatch(/move an objective up or down his order/);
  });

  it("in Spanish the greeting names his number one too", () => {
    const o = boardOpening([{ name: "House: Buy a house", light: "red" }], "Team desk manager", "Marcus");
    expect(spanishGreeting(o)).toMatch(/^Hola \S+, soy Marcus, tu Team desk manager\. Tu número uno ahora mismo es House: Buy a house: ¿empezamos por ahí, o qué tienes en mente\?$/);
  });
});
