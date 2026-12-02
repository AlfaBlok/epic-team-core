import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDb, type DB } from "../src/db.js";
import { seatHeldElsewhere } from "../src/cycle/threadBinding.js";

// A seat hold left behind by a run that ended (a restart mid-launch never released it) no longer keeps the seat
// "held elsewhere" for good; a hold of a run still going still does.

let dir: string | undefined;
afterEach(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function setup(): DB {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "console-seathold-"));
  const db = openDb(path.join(dir, "console.db"));
  db.exec("CREATE TABLE IF NOT EXISTS cycle_seat_hold (run_id TEXT PRIMARY KEY, seat TEXT NOT NULL)");
  return db;
}
const run = (db: DB, id: string, world: string, outcome: string, endedAt: string | null) =>
  db
    .prepare("INSERT INTO runs (id, assignment_id, started_at, ended_at, outcome, tenant_id) VALUES (?, 'as1', ?, ?, ?, ?)")
    .run(id, "2026-12-01T00:40:00Z", endedAt, outcome, world);
const hold = (db: DB, id: string, seat: string) => db.prepare("INSERT INTO cycle_seat_hold (run_id, seat) VALUES (?, ?)").run(id, seat);

describe("seat holds expire with their run", () => {
  it("a planted stale hold of a failed run does not hold the seat", () => {
    const db = setup();
    run(db, "r-stale", "home", "failed", "2026-12-01T00:41:00Z");
    hold(db, "r-stale", "seat3");
    expect(seatHeldElsewhere(db, "es-tina-1a2b", "seat3")).toBe(false);
  });
  it("a hold whose run ended with any terminal outcome does not hold the seat", () => {
    const db = setup();
    for (const [i, o] of ["progressed", "blocked", "monitoring", "idle", "blank_report", "stopped"].entries()) {
      run(db, `r-${i}`, "home", o, "2026-12-01T01:00:00Z");
      hold(db, `r-${i}`, `seat${10 + i}`);
      expect(seatHeldElsewhere(db, "es-tina-1a2b", `seat${10 + i}`)).toBe(false);
    }
  });
  it("a hold of a run still launching (deferred, not ended) or running still holds the seat", () => {
    const db = setup();
    run(db, "r-launch", "home", "deferred", null);
    hold(db, "r-launch", "seat4");
    expect(seatHeldElsewhere(db, "es-tina-1a2b", "seat4")).toBe(true);
    run(db, "r-run", "home", "running", null);
    hold(db, "r-run", "seat5");
    expect(seatHeldElsewhere(db, "es-tina-1a2b", "seat5")).toBe(true);
  });
});
