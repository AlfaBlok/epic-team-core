import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDb, type DB } from "../src/db.js";
import { sqlOff } from "../src/sqlOff.js";

/** the timed checks' SQL reads run on a worker thread with their own read-only connection. */
let done: (() => Promise<void>) | undefined;
afterEach(async () => {
  await done?.();
  done = undefined;
});

const fileDb = (): DB => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "e48s235-"));
  const db = openDb(path.join(dir, "console.db"));
  db.exec("CREATE TABLE IF NOT EXISTS t (id INTEGER PRIMARY KEY, v TEXT)");
  done = async () => {
    await sqlOff(db).close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return db;
};

describe("off-thread reads of the timed checks", () => {
  it("returns the same rows as the main connection and sees a write committed just before", async () => {
    const db = fileDb();
    const off = sqlOff(db);
    expect(sqlOff(db)).toBe(off); // one reader per database file
    db.prepare("INSERT INTO t (v) VALUES (?), (?)").run("a", "b");
    const sql = "SELECT id, v FROM t WHERE v >= ? ORDER BY id";
    expect(await off.all(sql, "a")).toEqual(db.prepare(sql).all("a"));
    db.prepare("INSERT INTO t (v) VALUES ('c')").run();
    expect((await off.all<{ v: string }>("SELECT v FROM t ORDER BY id")).map((r) => r.v)).toEqual(["a", "b", "c"]);
    expect(off.stats().off).toBe(2);
    expect(off.stats().inline).toBe(0);
  });

  it("refuses a write and passes SQL errors back", async () => {
    const db = fileDb();
    await expect(sqlOff(db).all("INSERT INTO t (v) VALUES ('x') RETURNING id")).rejects.toThrow(/readonly|read-only|query_only/i);
    await expect(sqlOff(db).all("SELECT * FROM no_such_table")).rejects.toThrow(/no such table/);
    expect(db.prepare("SELECT count(*) AS n FROM t").get()).toEqual({ n: 0 });
  });

  it("keeps the main thread free while a slow read runs", async () => {
    const db = fileDb();
    // a read that takes a few hundred ms (a counting CTE), like a scan of all runs
    const slow = "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 3000000) SELECT count(*) AS n FROM c";
    let ticks = 0;
    const iv = setInterval(() => ticks++, 5);
    const t0 = Date.now();
    const rows = await sqlOff(db).all<{ n: number }>(slow);
    const took = Date.now() - t0;
    clearInterval(iv);
    expect(rows).toEqual([{ n: 3000000 }]);
    // the 5 ms timer kept firing while the read ran (on the main thread it would fire once, after)
    expect(ticks).toBeGreaterThanOrEqual(Math.floor(took / 5 / 4));
    expect(ticks).toBeGreaterThan(3);
  });

  it("an in-memory database reads on the main thread", async () => {
    const db = openDb(":memory:");
    db.exec("CREATE TABLE t (v TEXT)");
    db.prepare("INSERT INTO t VALUES ('m')").run();
    const off = sqlOff(db);
    expect(await off.all("SELECT v FROM t")).toEqual([{ v: "m" }]);
    expect(off.stats()).toMatchObject({ off: 0, inline: 1 });
    db.close();
  });
});
