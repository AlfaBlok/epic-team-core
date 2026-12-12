import { z } from "zod";
import type { DB } from "../db.js";

/**
 * The blueprint's build step 4 (docs/blueprint/README.md, "nothing gets lost, the work log"):
 * the work log and its continuations. Two tables in the ticket database (the console's, saved into the repo's
 * data/tickets/tickets.db with the tickets):
 *  - work_log: one row per run that worked a ticket, written when the run ends: what was done, what was made (links),
 *    what is needed from him, what may change a chapter. "An agent cannot kind of stop the session not having written
 *    into the log": the console writes the row from the run's finishing report, and the sweeper writes a failed row for a
 *    run that ended without one (replay case F14, "a result stayed inside another run").
 *  - work_continuation: "Does this log require a continuation? Is that continuation successfully completed?" A row names
 *    its continuations, each with the role that must act and a due time. One is done only when a row of that role on the
 *    same ticket points at it. Late: restarted once, then the objective manager, then him. A ticket cannot close while
 *    one is open.
 * Plain code, no LLM.
 */

export const DEFAULT_DUE_MS = 4 * 60 * 60_000;
/** the role a failed row hands its redo to when the ticket names none. */
export const WORKER_ROLE = "Ticket worker";

export interface ContinuationIn {
  /** the role that must act (Ticket worker, Delivery manager, Card packager, ...). */
  role: string;
  /** what it must do, one plain line. */
  what: string;
  /** when it is due: an ISO time, or minutes from now; 4 hours when absent. */
  due?: string;
  dueInMin?: number;
}

export interface WorkLogIn {
  runId: string;
  /** the ticket's row code (E907-S3) and, when known, its queue key (repo/code). */
  code: string;
  key?: string;
  role: string;
  outcome: string;
  done: string;
  made?: string[];
  needsHim?: string;
  chapters?: string[];
  continuations?: ContinuationIn[];
  /** the continuation ids this row answers (open ones of its own role on its ticket are answered when absent). */
  answers?: number[];
  /** the engine wrote this row for a run that ended without one. */
  failed?: boolean;
}

export interface WorkLogRow {
  id: number;
  runId: string;
  code: string;
  key: string | null;
  role: string;
  at: string;
  outcome: string;
  done: string;
  made: string[];
  needsHim: string | null;
  chapters: string[];
  failed: boolean;
}

export type ContinuationState = "open" | "done";
export interface Continuation {
  id: number;
  code: string;
  key: string | null;
  fromRun: string;
  role: string;
  what: string;
  dueAt: string;
  state: ContinuationState;
  /** how far a late one went: 0 none, 1 restarted, 2 the objective manager, 3 him. */
  escalated: number;
  doneBy: string | null;
  createdAt: string;
}

export function ensureWorkLog(db: DB): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS work_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL UNIQUE,
      code TEXT NOT NULL,
      key TEXT,
      role TEXT NOT NULL,
      at TEXT NOT NULL,
      outcome TEXT NOT NULL,
      done TEXT NOT NULL,
      made TEXT NOT NULL DEFAULT '[]',
      needs_him TEXT,
      chapters TEXT NOT NULL DEFAULT '[]',
      failed INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS work_log_code ON work_log (code, at);
    CREATE TABLE IF NOT EXISTS work_continuation (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL,
      key TEXT,
      from_run TEXT NOT NULL,
      role TEXT NOT NULL,
      what TEXT NOT NULL,
      due_at TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'open',
      escalated INTEGER NOT NULL DEFAULT 0,
      done_by TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS work_continuation_open ON work_continuation (state, due_at);
    CREATE TABLE IF NOT EXISTS work_log_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
}

const arr = (s: string | null): string[] => {
  try {
    const v = JSON.parse(s ?? "[]");
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
};
const roleKey = (r: string) => r.trim().toLowerCase().replace(/\s+/g, " ");
type LogRaw = { id: number; run_id: string; code: string; key: string | null; role: string; at: string; outcome: string; done: string; made: string; needs_him: string | null; chapters: string; failed: number };
type ContRaw = { id: number; code: string; key: string | null; from_run: string; role: string; what: string; due_at: string; state: string; escalated: number; done_by: string | null; created_at: string };
const toLog = (r: LogRaw): WorkLogRow => ({ id: r.id, runId: r.run_id, code: r.code, key: r.key, role: r.role, at: r.at, outcome: r.outcome, done: r.done, made: arr(r.made), needsHim: r.needs_him, chapters: arr(r.chapters), failed: !!r.failed });
const toCont = (r: ContRaw): Continuation => ({ id: r.id, code: r.code, key: r.key, fromRun: r.from_run, role: r.role, what: r.what, dueAt: r.due_at, state: r.state as ContinuationState, escalated: r.escalated, doneBy: r.done_by, createdAt: r.created_at });

export function createWorkLog(db: DB, o: { now?: () => Date } = {}) {
  ensureWorkLog(db);
  const now = () => o.now?.() ?? new Date();
  // when the work log began: a run that ended before it never gets a failed row (it could not have written one)
  db.prepare("INSERT OR IGNORE INTO work_log_meta (key, value) VALUES ('since', ?)").run(now().toISOString());
  const sinceAt = (db.prepare("SELECT value FROM work_log_meta WHERE key = 'since'").get() as { value: string }).value;
  const since = () => sinceAt;

  const entryOf = (runId: string): WorkLogRow | undefined => {
    const r = db.prepare("SELECT * FROM work_log WHERE run_id = ?").get(runId) as LogRaw | undefined;
    return r ? toLog(r) : undefined;
  };
  const entries = (code: string): WorkLogRow[] => (db.prepare("SELECT * FROM work_log WHERE code = ? ORDER BY at, id").all(code) as LogRaw[]).map(toLog);
  const open = (code?: string): Continuation[] =>
    (code
      ? (db.prepare("SELECT * FROM work_continuation WHERE state = 'open' AND code = ? ORDER BY due_at, id").all(code) as ContRaw[])
      : (db.prepare("SELECT * FROM work_continuation WHERE state = 'open' ORDER BY due_at, id").all() as ContRaw[])
    ).map(toCont);
  const continuations = (code: string): Continuation[] => (db.prepare("SELECT * FROM work_continuation WHERE code = ? ORDER BY id").all(code) as ContRaw[]).map(toCont);

  /**
   * the run's one row (a second write for the same run changes nothing and returns the first). Its continuations are
   * opened; the continuations it answers (named, else every open one of its own role on its ticket, when it did not fail)
   * are closed by it. Returns the row and what it opened and closed.
   */
  function write(e: WorkLogIn): { entry: WorkLogRow; opened: Continuation[]; closed: number[]; existed: boolean } {
    const had = entryOf(e.runId);
    if (had) return { entry: had, opened: [], closed: [], existed: true };
    const at = now();
    const iso = at.toISOString();
    let opened: Continuation[] = [];
    let closed: number[] = [];
    db.transaction(() => {
      db.prepare(
        "INSERT INTO work_log (run_id, code, key, role, at, outcome, done, made, needs_him, chapters, failed) VALUES (@run_id, @code, @key, @role, @at, @outcome, @done, @made, @needs_him, @chapters, @failed)",
      ).run({
        run_id: e.runId,
        code: e.code,
        key: e.key ?? null,
        role: e.role.trim() || WORKER_ROLE,
        at: iso,
        outcome: e.outcome,
        done: e.done.replace(/\s+/g, " ").trim().slice(0, 2_000) || "(nothing said)",
        made: JSON.stringify((e.made ?? []).slice(0, 20)),
        needs_him: e.needsHim?.trim() || null,
        chapters: JSON.stringify((e.chapters ?? []).slice(0, 20)),
        failed: e.failed ? 1 : 0,
      });
      if (!e.failed) {
        const mine = open(e.code).filter((c) => roleKey(c.role) === roleKey(e.role) && c.fromRun !== e.runId);
        const named = e.answers ? new Set(e.answers) : undefined;
        for (const c of mine) {
          if (named && !named.has(c.id)) continue;
          db.prepare("UPDATE work_continuation SET state = 'done', done_by = ? WHERE id = ? AND state = 'open'").run(e.runId, c.id);
          closed.push(c.id);
        }
      }
      const ins = db.prepare("INSERT INTO work_continuation (code, key, from_run, role, what, due_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
      for (const c of (e.continuations ?? []).slice(0, 10)) {
        const due = c.due && Number.isFinite(Date.parse(c.due)) ? new Date(Date.parse(c.due)) : new Date(at.getTime() + (c.dueInMin ? c.dueInMin * 60_000 : DEFAULT_DUE_MS));
        const id = Number(ins.run(e.code, e.key ?? null, e.runId, c.role.trim() || WORKER_ROLE, c.what.replace(/\s+/g, " ").trim().slice(0, 500), due.toISOString(), iso).lastInsertRowid);
        opened.push(toCont(db.prepare("SELECT * FROM work_continuation WHERE id = ?").get(id) as ContRaw));
      }
    })();
    return { entry: entryOf(e.runId)!, opened, closed, existed: false };
  }

  /**
   * the engine's row for a run that ended without its own: failed, with one continuation for the ticket's owner role to
   * redo the step, due in 4 hours. Nothing when the run already has its row.
   */
  function writeFailed(x: { runId: string; code: string; key?: string; role?: string; endedAt?: string }): Continuation | undefined {
    if (entryOf(x.runId)) return undefined;
    const role = x.role?.trim() || WORKER_ROLE;
    const w = write({
      runId: x.runId,
      code: x.code,
      ...(x.key ? { key: x.key } : {}),
      role,
      outcome: "failed",
      failed: true,
      done: `the run ended${x.endedAt ? ` at ${x.endedAt.slice(0, 16)}Z` : ""} without its work log row: what it did is not on the ticket`,
      continuations: [{ role, what: `redo the step of run ${x.runId}: it ended without its work log row, so its result never reached the ticket` }],
    });
    return w.opened[0];
  }

  /** the next step for a late continuation: 1 restart it once, 2 the objective manager, 3 him (each with a new due time). */
  function escalate(id: number, step: 1 | 2 | 3): void {
    const due = new Date(now().getTime() + DEFAULT_DUE_MS).toISOString();
    db.prepare("UPDATE work_continuation SET escalated = ?, due_at = ? WHERE id = ? AND state = 'open'").run(step, due, id);
  }
  /** open continuations past their due time that can still go one step further. */
  const late = (at: Date = now()): Continuation[] =>
    (db.prepare("SELECT * FROM work_continuation WHERE state = 'open' AND due_at <= ? AND escalated < 3 ORDER BY due_at, id").all(at.toISOString()) as ContRaw[]).map(toCont);
  const lateCount = (at: Date = now()): number => (db.prepare("SELECT COUNT(*) n FROM work_continuation WHERE state = 'open' AND due_at <= ?").get(at.toISOString()) as { n: number }).n;

  return { since, write, writeFailed, entryOf, entries, open, continuations, late, lateCount, escalate };
}
export type WorkLog = ReturnType<typeof createWorkLog>;

/**
 * the work log fields a run's finishing PATCH may carry (`workLog: {...}`); the console fills the rest from the run
 * (what it did from its summary, what it made from the links in it, continuations from `continuation: <role> — <what>`).
 */
export const workLogPatch = z
  .object({
    done: z.string().max(2_000).optional(),
    made: z.array(z.string().max(500)).max(20).optional(),
    needsHim: z.string().max(1_000).optional(),
    chapters: z.array(z.string().max(200)).max(20).optional(),
    continuations: z
      .array(z.object({ role: z.string().min(1).max(80), what: z.string().min(1).max(500), due: z.string().max(40).optional(), dueInMin: z.number().int().positive().max(14 * 24 * 60).optional() }).strict())
      .max(10)
      .optional(),
    answers: z.array(z.number().int().positive()).max(20).optional(),
  })
  .strict();
export type WorkLogPatch = z.infer<typeof workLogPatch>;

/** links in a run's summary and outcomes: what it made. */
export function linksIn(...texts: (string | undefined)[]): string[] {
  const out = new Set<string>();
  for (const t of texts) for (const m of (t ?? "").matchAll(/https?:\/\/[^\s)\]"'>]+/g)) out.add(m[0].replace(/[.,;:]+$/, ""));
  return [...out].slice(0, 20);
}

/** the line a run's work log continuation ask reads in its summary: `continuation: <role> — <what> (due <ISO>)`. */
const CONT_LINE = /\bcontinuation:\s*([^—\n;]+?)\s+[—-]+\s+([^\n;]+?)(?:\s*\(due\s+([0-9T:\-Z]+)\))?(?=$|[\n;])/gi;
export function continuationsIn(summary: string): ContinuationIn[] {
  const out: ContinuationIn[] = [];
  for (const m of summary.matchAll(CONT_LINE)) out.push({ role: m[1].trim(), what: m[2].trim(), ...(m[3] ? { due: m[3] } : {}) });
  return out;
}
