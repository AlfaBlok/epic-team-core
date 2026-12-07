import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { rowTitle } from "../src/review/followups.js";
import { keep, type KeepItem } from "../src/review/kept.js";
import { readyOf, rowLabelledUrgent } from "../src/review/ready.js";

/**
 * E948-S275 (the owner 6 Dec 23:04Z: "It got lost, bro, again. ... We cannot possibly have this happen so often"): the desk
 * filed his phone comparison as `URGENT: …`, told him it was marked urgent, and its card still reached him outside Urgent.
 * One label: the row's title as the desk files it, read the same way by the card face and by a quiet line with no face.
 */
const SPINE = [
  "## Ledger",
  "| ID | Role | Agent | Title | Status |",
  "| --- | --- | --- | --- | --- |",
  '| X1-S22 | Ticket worker | run_a | URGENT: TEST three phones side by side: weight, battery. His voice note vn_0000aaaa: "compare the weight" | review |',
  '| X1-S21 | Ticket worker | run_b | URGENT: TEST one phone across Europe. His chat: "where is the list" | blocked: waits on X1-A27 |',
  '| X1-S23 | Ticket worker | run_c | One-off, TOP PRIORITY: TEST a phone now | review |',
  "| X1-S24 | Ticket worker | run_d | Cards marked urgent land in Urgent: a fix of the check | review |",
  "",
].join("\n");

describe("the desk's urgent filing is the label (E948-S275)", () => {
  it("reads the row's title label, never the word urgent in the middle", () => {
    expect(rowTitle(SPINE, "X1-S22")).toMatch(/^URGENT: TEST three phones/);
    expect(rowLabelledUrgent(rowTitle(SPINE, "X1-S22")!)).toBe(true);
    expect(rowLabelledUrgent(rowTitle(SPINE, "X1-S21")!)).toBe(true);
    expect(rowLabelledUrgent(rowTitle(SPINE, "X1-S23")!)).toBe(true);
    // a row about urgent cards is not an urgent request
    expect(rowLabelledUrgent(rowTitle(SPINE, "X1-S24")!)).toBe(false);
    expect(rowTitle(SPINE, "X1-S99")).toBeUndefined();
  });

  it("a card of a row filed URGENT is urgent, with no urgent word of his", () => {
    const t = rowTitle(SPINE, "X1-S22")!;
    const r = readyOf({ words: [t], source: 'Sam, 6 December: "compare the weight, the battery"', labelled: rowLabelledUrgent(t), evidence: { url: "https://example.com/compare" } });
    expect(r?.why).toBe("urgent");
  });

  it("a quiet line of an URGENT row gone back to work stays in Urgent", () => {
    const db = openDb(":memory:");
    let status = "review";
    const deps = {
      db,
      now: () => new Date("2026-12-06T22:50:00Z"),
      statusOf: () => status,
      pressedSince: () => false,
      urgentOf: (_repo: string, _path: string, ref: string) => rowLabelledUrgent(rowTitle(SPINE, ref) ?? ""),
    };
    const held: KeepItem = {
      id: "rv_s21",
      ref: "X1-S21",
      repo: "one-offs-x",
      path: "docs/spines/root.md",
      title: rowTitle(SPINE, "X1-S21")!,
      status: "review",
      state: "review",
      verdict: { kind: "fails-qc" },
      face: { about: "One phone across Europe", source: 'Sam, 6 December: "where is the list"', ready: { why: "ready" } },
    };
    // held before he ever saw it: the quiet line is recorded
    expect(keep(deps, [], [held])).toHaveLength(1);
    // the row goes back to work (blocked on an ask): the quiet line has no face, its row's label places it
    status = "blocked: waits on X1-A27";
    const out = keep<KeepItem>(deps, [], []);
    expect(out).toHaveLength(1);
    expect(out[0].kept).toMatchObject({ kind: "updating", urgent: true });
    // a row with no label keeps its quiet line out of Urgent
    const plain = keep<KeepItem>({ ...deps, urgentOf: () => false }, [], []);
    expect(plain[0].kept?.urgent).toBeUndefined();
  });
});
