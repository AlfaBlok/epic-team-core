import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import type { DB } from "./db.js";

/**
 * SQL reads of the console's timed checks (the timed-wake tick, the reconcile tick, the idle-stop tick) run on a
 * worker thread with its own read-only connection to console.db, so a scan of the ~20k runs never holds a request on
 * the main thread. On a copy of production each of those reads took 20 to 50 ms on the console's one thread, the
 * idle stop's open-work read once per home thread, every minute (the console was frozen about 30 s per 5 min).
 *
 * WAL lets the worker read while the main thread writes; a write the main thread committed is seen by the next read.
 * One worker per database file, statements cached there, answers in order. Reads only: the worker's connection is
 * `query_only`, so a write sent here fails instead of racing the main connection. An in-memory database, a worker that
 * cannot start or has died, or CONSOLE_SQL_OFF=0 runs the same read on this thread (same rows, the old cost).
 */
export interface SqlOff {
  /** `db.prepare(sql).all(...args)`, run on the worker thread. Rejects with the SQL error (no such table, ...). */
  all<T>(sql: string, ...args: unknown[]): Promise<T[]>;
  /** Reads done off the main thread and on it since start, and the time they took there (for /api/health and tests). */
  stats(): { off: number; inline: number; offMs: number };
  close(): Promise<void>;
}

const WORKER = `
const { parentPort, workerData } = require("node:worker_threads");
const Database = require(workerData.lib);
const db = new Database(workerData.file, { fileMustExist: true });
db.pragma("busy_timeout = 5000");
db.pragma("query_only = ON");
const stmts = new Map();
parentPort.on("message", ({ id, sql, args }) => {
  const t0 = performance.now();
  try {
    let st = stmts.get(sql);
    if (!st) { st = db.prepare(sql); if (stmts.size > 200) stmts.clear(); stmts.set(sql, st); }
    parentPort.postMessage({ id, rows: st.all(...args), ms: performance.now() - t0 });
  } catch (e) {
    parentPort.postMessage({ id, error: String((e && e.message) || e), ms: performance.now() - t0 });
  }
});
`;

const byFile = new Map<string, SqlOff>();

/** The off-thread reader of this database (one per file, shared by every check). */
export function sqlOff(db: DB): SqlOff {
  const file = db.memory || !db.name || db.name === ":memory:" ? "" : db.name;
  const have = file ? byFile.get(file) : undefined;
  if (have) return have;
  const s = createSqlOff(db, file);
  if (file) byFile.set(file, s);
  return s;
}

function createSqlOff(db: DB, file: string): SqlOff {
  let off = !!file && process.env.CONSOLE_SQL_OFF !== "0";
  let worker: Worker | undefined;
  let seq = 0;
  const waits = new Map<number, { resolve: (rows: unknown[]) => void; reject: (e: Error) => void; sql: string; args: unknown[] }>();
  const n = { off: 0, inline: 0, offMs: 0 };

  const inline = <T>(sql: string, args: unknown[]): Promise<T[]> => {
    n.inline++;
    try {
      return Promise.resolve(db.prepare(sql).all(...args) as T[]);
    } catch (e) {
      return Promise.reject(e as Error);
    }
  };

  const start = (): Worker | undefined => {
    if (worker) return worker;
    try {
      const lib = createRequire(import.meta.url).resolve("better-sqlite3");
      const w = new Worker(WORKER, { eval: true, workerData: { lib, file } });
      w.unref();
      w.on("message", (m: { id: number; rows?: unknown[]; error?: string; ms: number }) => {
        const p = waits.get(m.id);
        if (!p) return;
        waits.delete(m.id);
        n.off++;
        n.offMs += m.ms;
        if (m.error !== undefined) p.reject(new Error(m.error));
        else p.resolve(m.rows ?? []);
      });
      const down = (why: string) => {
        if (worker !== w) return;
        worker = undefined;
        off = false; // once down, this process reads on its own thread (a restart tries the worker again)
        console.warn(`sql off-thread reader: ${why}; reading on the main thread`);
        const pending = [...waits.values()];
        waits.clear();
        for (const p of pending) inline(p.sql, p.args).then(p.resolve, p.reject);
      };
      w.on("error", (e) => down(e.message));
      w.on("exit", (code) => down(`worker exited (${code})`));
      worker = w;
      return w;
    } catch (e) {
      off = false;
      console.warn(`sql off-thread reader: ${(e as Error).message}; reading on the main thread`);
      return undefined;
    }
  };

  return {
    all<T>(sql: string, ...args: unknown[]): Promise<T[]> {
      const w = off ? start() : undefined;
      if (!w) return inline<T>(sql, args);
      const id = ++seq;
      return new Promise<T[]>((resolve, reject) => {
        waits.set(id, { resolve: resolve as (rows: unknown[]) => void, reject, sql, args });
        w.postMessage({ id, sql, args });
      });
    },
    stats: () => ({ ...n, offMs: Math.round(n.offMs) }),
    async close() {
      const w = worker;
      worker = undefined;
      if (file && byFile.get(file)) byFile.delete(file);
      if (w) await w.terminate();
    },
  };
}

