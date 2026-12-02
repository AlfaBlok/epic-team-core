import { describe, expect, it } from "vitest";
import { openDeps, releaseWaiting, writeFollowups } from "../src/review/followups.js";
import { waitingLine } from "../src/review/review.js";

/**
 * A follow-up his Start press makes whose words name a row still open waits on that row (its Deps cell names it),
 * never reads ready, and turns ready when that row closes (one once sat ready over 18 hours behind a row in his review).
 */
const SPINE = [
  "# EPIC-907",
  "",
  "## Issue Ledger",
  "",
  "| ID | Role | Owner | Title | Status | Depends On | PR | Base | Latest Evidence | Verified | Next Action |",
  "|---|---|---|---|---|---|---|---|---|---|---|",
  "| E907-S46 | Ticket worker | run_x | Landing page | review | none | none | main | page | 2026-12-01 | followups: none |",
  "| E907-S48 | Ticket worker | run_y | Old research | done (approved by Sam 2026-11-30) | none | none | main | page | 2026-11-30 | none |",
  "| E907-S49 | Ticket worker | run_z | Health data | review | none | none | main | page | 2026-12-01 | followups: none |",
  "",
].join("\n");

describe("openDeps", () => {
  it("names only rows of this spine that are still open, never the row being closed", () => {
    expect(openDeps(SPINE, "E907-S46", "health lines grow once E907-S49 closes")).toEqual(["E907-S49"]);
    expect(openDeps(SPINE, "E907-S46", "after E907-S48 and E907-S46", "E908-S1 too")).toEqual([]);
    expect(openDeps(SPINE, "E907-S46", "health lines grow once the three data gaps close")).toEqual([]);
  });
});

describe("writeFollowups and releaseWaiting", () => {
  const picks = [
    { title: "health lines grow", why: "once the data gaps E907-S49 found close", start: true },
    { title: "the clinic emails", start: true },
    { title: "later idea after E907-S49", start: false },
  ];
  const f = writeFollowups(SPINE, "E907-S46", picks, "2026-12-01", "Sam");
  if ("skip" in f) throw new Error(f.skip);
  const row = (t: string, ref: string) => t.split("\n").find((l) => l.startsWith(`| ${ref} |`))!.split(" | ");

  it("writes a follow-up whose named row is open waiting on it, with that row in its Deps cell", () => {
    expect(f.rows.map((r) => [r.ref, r.status, r.on])).toEqual([
      ["E907-S50", "waiting", ["E907-S49"]],
      ["E907-S51", "ready", undefined],
      ["E907-S52", "draft", undefined],
    ]);
    expect(row(f.text, "E907-S50")[4]).toBe("waiting (on E907-S49: turns ready when it closes, never a ready row)");
    expect(row(f.text, "E907-S50")[5]).toBe("E907-S46, E907-S49");
    expect(row(f.text, "E907-S50")[10]).toMatch(/^worker once E907-S49 closes/);
    expect(row(f.text, "E907-S51")[4]).toBe("ready");
    expect(row(f.text, "E907-S51")[5]).toBe("E907-S46");
  });
  it("tells the Delivery Manager never to dispatch it", () => {
    const line = waitingLine(f.rows.filter((r) => r.status === "waiting"));
    expect(line).toContain("Waiting on E907-S49, never dispatch: E907-S50");
  });
  it("turns it ready when that row closes, and leaves other rows alone", () => {
    const closed = f.text.replace("| E907-S49 | Ticket worker | run_z | Health data | review |", "| E907-S49 | Ticket worker | run_z | Health data | done (approved by Sam 2026-12-02) |");
    const r = releaseWaiting(closed, "E907-S49", "2026-12-02");
    expect(r.rows).toEqual(["E907-S50"]);
    expect(row(r.text, "E907-S50")[4]).toBe("ready (E907-S49 closed 2026-12-02)");
    expect(row(r.text, "E907-S50")[10]).toBe("worker |");
    expect(row(r.text, "E907-S51")[4]).toBe("ready");
    expect(releaseWaiting(closed, "E907-S46", "2026-12-02").rows).toEqual([]);
  });
  it("keeps waiting while another named row is still open", () => {
    const two = f.text.replace("waiting (on E907-S49:", "waiting (on E907-S49, E907-S46:");
    expect(releaseWaiting(two, "E907-S49", "2026-12-02").rows).toEqual([]);
  });
});
