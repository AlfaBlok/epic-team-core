import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb, type DB } from "../src/db.js";
import { createStore } from "../src/store.js";
import { computeReviewRows } from "../src/review/rows.js";
import { mergedInto } from "../src/review/face.js";
import { parseCard } from "../src/review/card.js";
import { cardText, makeRepo, spineText } from "./reviewFixture.js";

/**
 * E948-S278 iteration 2 (the owner 7 Dec, vn_3b66bcc6): "The merge should not be a discard. A merge is a merge ... We're
 * not discarding either. We are keeping both into one single card." A row folded into another keeps its card whole
 * inside the card that stays: its title, source, delivered lines, link and question. Temp repos only.
 */
const EPIC = "docs/spines/epic-941.md";
const ROOT = "# EPIC: home_repo\n\nProject name: [The team console](https://team.example/)\nRoot spine: self\n\n## Current State\n\nStatus: active\n";

let tmp: string;
let db: DB;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "console-e48s278-"));
  db = openDb(path.join(tmp, "console.db"));
});
afterEach(() => {
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function repo(s20: string, s22: string) {
  const text = spineText("EPIC-941", "Phones", [
    { id: "E941-S20", title: "Every phone option in Milan", status: s20, evidence: "https://team.example/" },
    { id: "E941-S22", title: "Four phones compared", status: s22, evidence: "https://team.example/compare" },
  ], ["Goal sentence: Pick a phone.", ""]);
  return makeRepo(tmp, "home_repo", {
    "docs/spines/root.md": ROOT,
    [EPIC]: text,
    "docs/cards/shot.png": "",
    "docs/cards/E941-S20.md": cardText("E941-S20", { title: "The phone list for Milan was made so you can pick one.", evidence: "https://team.example/" }),
    "docs/cards/E941-S22.md": cardText("E941-S22", { title: "Four phones were compared side by side for you.", evidence: "https://team.example/compare" }),
  }, { cards: false });
}

const store = () => {
  const s = createStore(db);
  s.createMilestone({ title: "home_repo", repo: "home_repo", path: "docs/spines/root.md", owner: "", paused: false });
  return s;
};

describe("E948-S278 a merge keeps both cards in one", () => {
  it("the card that stays carries the folded card whole: title, delivered, link, question", () => {
    repo("review", "done (folded into E941-S20)");
    const rows = computeReviewRows(store(), tmp).rows;
    expect(rows.map((r) => r.ref)).toEqual(["E941-S20"]);
    const face = rows[0].face!;
    expect(face.title).toBe("The phone list for Milan was made so you can pick one.");
    expect(face.merged).toEqual([
      {
        ref: "E941-S22",
        title: "Four phones were compared side by side for you.",
        source: 'Your voice note of 12 Nov: "keep the test page".',
        delivered: [
          { ok: true, text: "The page opens on a laptop." },
          { ok: true, text: "The page opens on a phone." },
        ],
        evidence: { url: "https://team.example/compare", label: expect.any(String) },
        decision: "Is the test page good enough to keep? The team recommends keeping it.",
      },
    ]);
  });

  it("either way round: the older folded into the newer is kept the same", () => {
    repo("done (folded into E941-S22)", "review");
    const [row] = computeReviewRows(store(), tmp).rows;
    expect(row.ref).toBe("E941-S22");
    expect(row.face!.merged?.map((m) => [m.ref, m.title])).toEqual([["E941-S20", "The phone list for Milan was made so you can pick one."]]);
  });

  it("no fold, nothing merged; superseded is not a merge", () => {
    repo("review", "review");
    expect(computeReviewRows(store(), tmp).rows.every((r) => !r.face?.merged)).toBe(true);
    expect([mergedInto("done (folded into X9-S20)"), mergedInto("merged into row E941-S1"), mergedInto("superseded by E941-S2"), mergedInto("done")]).toEqual(["X9-S20", "E941-S1", undefined, undefined]);
  });

  it("a single-quoted value shows its apostrophe once", () => {
    expect(parseCard("---\nrow: X\nsource: 'Your chat: \"I can''t see anything\"'\n---\n")?.source).toBe('Your chat: "I can\'t see anything"');
  });
});
