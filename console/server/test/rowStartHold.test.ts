import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isCardFixRun, rowStartHold, startHoldOf } from "../src/review/startHold.js";
import { queueNow } from "../src/review/queueNow.js";

/**
 * his yes on the 48 h audit (vn_63dc4fee, 15 Dec): "dispatch the full-scale fix". 30 of 204 worker runs in
 * 48 h found no work left (row done, in review, parked or leased). Every worker start asks one gate first.
 */

const NOW = Date.parse("2026-12-15T20:00:00Z");
const spine = (rows: string[]) =>
  [
    "# Epic",
    "",
    "## Issue Ledger",
    "",
    "| ID | Owner | Title | Status |",
    "|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
const checkout = (rows: string[]) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "e10s82-"));
  fs.mkdirSync(path.join(dir, "docs", "spines"), { recursive: true });
  fs.writeFileSync(path.join(dir, "docs", "spines", "epic-1.md"), spine(rows));
  return dir;
};

describe("no worker on a row with no work left", () => {
  const dir = checkout([
    "| E907-S1 | unassigned | Built thing | done (approved by Sam 2026-12-14) |",
    "| E907-S2 | unassigned | Waits on him | review |",
    "| E907-S3 | unassigned | Snoozed card | review — snoozed until: 2027-03-01 |",
    "| E907-S4 | unassigned | Parked idea | deferred (parked by Sam 18 Nov) |",
    "| E907-S5 | run_other — claimed 2026-12-15T19:00Z, lease until 2026-12-15T21:00Z | Leased | active |",
    "| E907-S6 | run_old — claimed 2026-12-15T10:00Z, lease until 2026-12-15T12:00Z | Lease ran out | active |",
    "| E907-S7 | unassigned | Ready work | ready |",
    "| E907-S8 | unassigned | Sent back | active (iteration 2, relaunched by Sam 2026-12-15: more) |",
    "| E907-S9 | unassigned | Folded | done (folded into E907-S7) |",
    "| E907-S10 | unassigned | Superseded | superseded by E907-S7 |",
    "| E907-S11 | unassigned | Waits a day | monitoring (until 2026-12-16T20:20Z: read the measure) |",
    "| E907-S12 | unassigned | Wait over | monitoring (until 2026-12-15T10:00Z: read it) |",
  ]);
  const hold = (row: string, o: Parameters<typeof rowStartHold>[2] = {}) => rowStartHold(dir, row, { now: NOW, ...o })?.code;

  it("holds a closed, parked or in-review row", () => {
    expect(hold("E907-S1")).toBe("row_closed");
    expect(hold("E907-S9")).toBe("row_closed");
    expect(hold("E907-S10")).toBe("row_closed");
    expect(hold("E907-S4")).toBe("row_parked");
    expect(hold("E907-S2")).toBe("row_in_review");
    expect(hold("E907-S3")).toBe("row_in_review");
  });

  it("starts ready and sent-back rows, and a row found in no spine", () => {
    expect(hold("E907-S7")).toBeUndefined();
    expect(hold("E907-S8")).toBeUndefined();
    expect(hold("E907-S99")).toBeUndefined();
    expect(rowStartHold(undefined, "E907-S1")).toBeUndefined();
  });

  it("a held card's fix is the one start a review row takes", () => {
    expect(hold("E907-S2", { cardFix: true })).toBeUndefined();
    expect(hold("E907-S1", { cardFix: true })).toBe("row_closed");
  });

  it("a live lease holds it as claim.py does (exit 3), even when its run ended; its own claim does not", () => {
    expect(hold("E907-S5")).toBe("row_leased");
    expect(hold("E907-S5", { alive: () => false })).toBe("row_leased");
    expect(hold("E907-S5", { self: ["run_other"] })).toBeUndefined();
    expect(hold("E907-S6")).toBeUndefined();
    // a holder still running holds the row past its lease's end
    expect(hold("E907-S6", { alive: (id) => id === "run_old" })).toBe("row_leased");
  });

  it("holds a row that waits until a time still ahead, and starts it once the time has passed", () => {
    expect(hold("E907-S11")).toBe("row_waits");
    expect(hold("E907-S12")).toBeUndefined();
  });

  it("says why in plain words, naming the row and its status", () => {
    const h = startHoldOf({ status: "review", path: "docs/spines/epic-1.md" }, "E907-S2", { now: NOW });
    expect(h?.message).toContain("E907-S2 is in review in docs/spines/epic-1.md");
  });

  it("the ticket queue's held-card retry carries its own request id, and a plain retry does not", async () => {
    const seen: string[] = [];
    const d = {
      store: { listAssignments: () => [{ id: "as_dm", milestoneId: "ms_1", personaId: "pe_dm", enabled: true }], listPersonas: () => [{ id: "pe_dm", name: "Delivery Manager" }], listMilestones: () => [] } as never,
      launch: async (_a: string, i: { clientRequestId: string }) => {
        seen.push(i.clientRequestId);
        return { run: { id: "run_x" }, replayed: false };
      },
      now: () => new Date(NOW),
    };
    await queueNow(d, { id: "ms_1" }, { ref: "E907-S2", title: "Waits", path: "docs/spines/epic-1.md", repo: "acme/x", why: "retry", cardFix: true });
    await queueNow(d, { id: "ms_1" }, { ref: "E907-S7", title: "Ready", path: "docs/spines/epic-1.md", repo: "acme/x", why: "retry" });
    expect(isCardFixRun({ clientRequestId: seen[0] })).toBe(true);
    expect(isCardFixRun({ clientRequestId: seen[1] })).toBe(false);
    expect(seen[1]).toMatch(/^E907-S7-now-/);
  });
});
