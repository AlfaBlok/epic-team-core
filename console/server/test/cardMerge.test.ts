import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb, type DB } from "../src/db.js";
import { createStore } from "../src/store.js";
import { computeReviewRows } from "../src/review/rows.js";
import { deliveredMaxOf, parseCard } from "../src/review/card.js";
import { mergeCards, mergedProblems, type MergedFields, type MergePart } from "../src/review/cardMerge.js";
import { cardText, makeRepo, spineText } from "./reviewFixture.js";

/**
 * E948-S278 iteration 3 (the owner 7 Dec 13:19Z, vn_4d878ee8): "Have a guy that takes the two guys and creates a third guy
 * that is not either one, it's the mixture of the two, and supersedes them and includes everything they had into a single
 * thing that I read." Temp repos and a fake merger only.
 */
const ROOT = "# EPIC: home_repo\n\nProject name: [The team console](https://team.example/)\nRoot spine: self\n\n## Current State\n\nStatus: active\n";

let tmp: string;
let db: DB;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "console-e48s278-3-"));
  db = openDb(path.join(tmp, "console.db"));
});
afterEach(() => {
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function repo(hostExtra: string[]) {
  const text = spineText("EPIC-941", "Phones", [
    { id: "E941-S20", title: "Every phone option in Milan", status: "review", evidence: "https://team.example/" },
    { id: "E941-S22", title: "Four phones compared", status: "done (folded into E941-S20)", evidence: "https://team.example/compare" },
  ], ["Goal sentence: Pick a phone.", ""]);
  makeRepo(tmp, "home_repo", {
    "docs/spines/root.md": ROOT,
    "docs/spines/epic-941.md": text,
    "docs/cards/shot.png": "",
    "docs/cards/E941-S20.md": cardText("E941-S20", { title: "Phones in Milan were listed and four compared for you.", evidence: "https://team.example/", extra: hostExtra }),
    "docs/cards/E941-S22.md": cardText("E941-S22", { title: "Four phones were compared side by side for you.", evidence: "https://team.example/compare" }),
  }, { cards: false });
  const s = createStore(db);
  s.createMilestone({ title: "home_repo", repo: "home_repo", path: "docs/spines/root.md", owner: "", paused: false });
  return s;
}

const parts: MergePart[] = [
  { ref: "E941-S20", title: "The phone list was made.", delivered: ["✓ Twelve phones listed."], evidence: "[List](https://team.example/)", decision: "Pick one?" },
  { ref: "E941-S22", title: "Four phones compared.", delivered: ["✓ Four compared."], evidence: "[Compare](https://team.example/compare)", decision: "Keep it?" },
];
const good: MergedFields = {
  title: "Milan phones were listed and the best four compared for you.",
  goal: "Pick a phone in Milan.",
  source: 'Your chat, 6 Dec: "compare these four models"',
  delivered: ["✓ Twelve phones listed in one [list](https://team.example/).", "✓ The four best compared side by side."],
  evidence: "[The comparison](https://team.example/compare)",
  look: "The four phones side by side, best first.",
  decision: "Is this the phone to buy? We recommend the first one.",
  options: [],
};

describe("E948-S278 iteration 3: a merge writes one new card that supersedes the parts", () => {
  it("a merged card is the one card he reads: the parts are named, never stacked under it", () => {
    const rows = computeReviewRows(repo(["made_from:", "  - 'E941-S20: The phone list for Milan was made.'", "  - 'E941-S22: Four phones were compared side by side for you. — https://team.example/compare'"]), tmp).rows;
    expect(rows.map((r) => r.ref)).toEqual(["E941-S20"]);
    expect(rows[0].face!.merged).toBeUndefined();
    expect(rows[0].face!.madeFrom).toEqual([
      { ref: "E941-S20", title: "The phone list for Milan was made." },
      { ref: "E941-S22", title: "Four phones were compared side by side for you.", url: "https://team.example/compare" },
    ]);
  });

  it("until the merge is written, the folded card stays whole under it (nothing lost meanwhile)", () => {
    const rows = computeReviewRows(repo([]), tmp).rows;
    expect(rows[0].face!.madeFrom).toBeUndefined();
    expect(rows[0].face!.merged?.map((m) => m.ref)).toEqual(["E941-S22"]);
  });

  it("a merged card that names only some folds still shows the rest whole", () => {
    const rows = computeReviewRows(repo(["made_from:", "  - 'E941-S20: The phone list.'"]), tmp).rows;
    expect(rows[0].face!.merged?.map((m) => m.ref)).toEqual(["E941-S22"]);
  });

  it("a merged card may hold three delivered lines a card, nine at most, a plain card three", () => {
    expect(deliveredMaxOf({ madeFrom: ["X1-S1: A", "X1-S2: B"] })).toBe(6);
    expect(deliveredMaxOf({ madeFrom: Array(8).fill("X1-S1: A") })).toBe(9);
    expect(deliveredMaxOf({})).toBe(3);
    expect(mergedProblems({ ...good, delivered: Array(6).fill("✓ A point.") }, parts, 2)).toEqual([]);
    expect(mergedProblems({ ...good, delivered: Array(7).fill("✓ A point.") }, parts, 2)).toEqual(["it has 7 delivered lines, it needs 1 to 6"]);
    expect(mergedProblems({ ...good, delivered: Array(9).fill("✓ A point.") }, parts, 8)).toEqual([]);
  });

  it("made_from parses as a list", () => {
    expect(parseCard("---\nrow: X1-S1\nmade_from:\n  - 'X1-S1: A'\n  - 'X1-S2: B'\nconfirm: yes\n---\n")?.madeFrom).toEqual(["X1-S1: A", "X1-S2: B"]);
  });

  it("the merger's card keeps every link and the card rules, or is asked again with what was wrong", async () => {
    expect(mergedProblems(good, parts)).toEqual([]);
    const dropped = { ...good, delivered: ["✓ Twelve phones listed.", "✓ The four best compared (side by side)."], evidence: "[Made up](https://elsewhere.example/)" };
    expect(mergedProblems(dropped, parts)).toEqual(expect.arrayContaining(["delivered line 2 has a semicolon, a bracket or a pipe", "the evidence link https://elsewhere.example/ is in no card: take it exactly from one card"]));
    const asked: string[] = [];
    const r = await mergeCards(async (_s, user) => (asked.push(user), { value: asked.length === 1 ? dropped : good, costUsd: 0.001 }), parts);
    expect(r.tries).toBe(2);
    expect(r.card.title).toBe(good.title);
    expect(asked[1]).toContain("is in no card");
  });

  it("refuses after a third bad answer, and needs two cards", async () => {
    await expect(mergeCards(async () => ({ value: { ...good, title: "" }, costUsd: 0 }), parts)).rejects.toThrow(/still breaks/);
    await expect(mergeCards(async () => ({ value: good, costUsd: 0 }), parts.slice(0, 1))).rejects.toThrow(/two cards/);
  });
});
