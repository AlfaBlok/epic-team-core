import { describe, expect, it } from "vitest";
import { writeFollowups } from "../src/review/followups.js";

/**
 * His late press on a card whose next step a row already carries starts no second row (the
 * card still named a step another row had built and he approved).
 */
const SPINE = [
  "# EPIC-907",
  "",
  "## Issue Ledger",
  "",
  "| ID | Role | Owner | Title | Status | Depends On | PR | Base | Latest Evidence | Verified | Next Action |",
  "|---|---|---|---|---|---|---|---|---|---|---|",
  "| E907-S46 | Ticket worker | run_x | Each wake opens on its objective | review | none | none | main | page | 2026-12-01 | followups: started E907-S47 (other sections leave) |",
  "| E907-S47 | Ticket worker | run_y | other objectives' sections leave a wake: follow-up of E907-S46 | done (approved by Sam 2026-12-01) | E907-S46 | none | main | page | 2026-12-01 | none |",
  "| E907-S48 | Ticket worker | run_z | other objectives' sections leave a wake | ready | none | none | main | page | 2026-12-01 | worker |",
  "",
].join("\n");

describe("writeFollowups", () => {
  it("starts no row for a pick a row hanging on the closed row already carries, and keeps it in followups", () => {
    const f = writeFollowups(SPINE, "E907-S46", [{ title: "Other objectives' sections leave a wake", start: true }], "2026-12-02", "Sam");
    if ("skip" in f) throw new Error(f.skip);
    expect(f.rows).toEqual([]);
    expect(f.text.split("\n").filter((l) => l.startsWith("| E907-S")).length).toBe(3);
    expect(f.text).toMatch(/\| followups: started E907-S47 \(other sections leave\) \|$/m);
  });

  it("still starts a pick whose look-alike row does not hang on the closed row", () => {
    const f = writeFollowups(SPINE, "E907-S46", [{ title: "a new step", start: true }], "2026-12-02", "Sam");
    if ("skip" in f) throw new Error(f.skip);
    expect(f.rows.map((r) => r.ref)).toEqual(["E907-S49"]);
  });
});
