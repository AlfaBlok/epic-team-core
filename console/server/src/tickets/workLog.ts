import { z } from "zod";
import type { DB } from "../db.js";

/**
 * The blueprint's build step 4 (docs/blueprint/README.md, "nothing gets lost, the work log"), one record of a finish
 * (one record of a finish: the audit of 14 Dec, cuts 3 and 7): every worker run ends with exactly one work_log row in the ticket database (the
 * console's, saved into the repo's data/tickets/tickets.db with the tickets), written once:
 *  - from its finishing PATCH: what was done, what was made (links), what is needed from him, what may change a chapter.
 *    Code fills the rest from that one row (`filledFromLog`): the run summary and its outcomes when the report left them
 *    out, and the ticket's evidence line on the ticket queue.
 *  - a worker run is one the console launched on a ticket (cycle_worker_launch) or any child run whose summary starts
 *    with its row code (a manager's own dispatch). Before 14 Dec only the first kind got a row, so the step 6, 7 and 9
 *    runs of 13 Dec left none and no failed row (replay case F71).
 *  - a worker run that ended without its row gets a failed row from the sweeper (`workerRunsEndedSince`); the ticket's
 *    own deadline retries the work (tickets/ticketQueue.ts), so there is no second clock: the continuations table is
 *    retired (one used in two days, out of date, audit cut 7): nothing reads or writes its old table, left
 *    in place for a later release to remove (expand first, contract later).
 * Plain code, no LLM.
 */

/** the role a run's row is written under when the ticket names none. */
export const WORKER_ROLE = "Ticket worker";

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
type LogRaw = { id: number; run_id: string; code: string; key: string | null; role: string; at: string; outcome: string; done: string; made: string; needs_him: string | null; chapters: string; failed: number };
const toLog = (r: LogRaw): WorkLogRow => ({ id: r.id, runId: r.run_id, code: r.code, key: r.key, role: r.role, at: r.at, outcome: r.outcome, done: r.done, made: arr(r.made), needsHim: r.needs_him, chapters: arr(r.chapters), failed: !!r.failed });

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

  /** the run's one row: a second write for the same run changes nothing and returns the first. */
  function write(e: WorkLogIn): { entry: WorkLogRow; existed: boolean } {
    const had = entryOf(e.runId);
    if (had) return { entry: had, existed: true };
    db.prepare(
      "INSERT INTO work_log (run_id, code, key, role, at, outcome, done, made, needs_him, chapters, failed) VALUES (@run_id, @code, @key, @role, @at, @outcome, @done, @made, @needs_him, @chapters, @failed)",
    ).run({
      run_id: e.runId,
      code: e.code,
      key: e.key ?? null,
      role: e.role.trim() || WORKER_ROLE,
      at: now().toISOString(),
      outcome: e.outcome,
      done: e.done.replace(/\s+/g, " ").trim().slice(0, 2_000) || "(nothing said)",
      made: JSON.stringify((e.made ?? []).slice(0, 20)),
      needs_him: e.needsHim?.trim() || null,
      chapters: JSON.stringify((e.chapters ?? []).slice(0, 20)),
      failed: e.failed ? 1 : 0,
    });
    return { entry: entryOf(e.runId)!, existed: false };
  }

  /** the engine's failed row for a run that ended without its own; nothing when it already has one. */
  function writeFailed(x: { runId: string; code: string; key?: string; role?: string; endedAt?: string }): WorkLogRow | undefined {
    if (entryOf(x.runId)) return undefined;
    return write({
      runId: x.runId,
      code: x.code,
      ...(x.key ? { key: x.key } : {}),
      role: x.role?.trim() || WORKER_ROLE,
      outcome: "failed",
      failed: true,
      done: `the run ended${x.endedAt ? ` at ${x.endedAt.slice(0, 16)}Z` : ""} without its work log row: what it did is not on the ticket`,
    }).entry;
  }

  return { since, write, writeFailed, entryOf, entries };
}
export type WorkLog = ReturnType<typeof createWorkLog>;

/** a ledger row code (E907-S3, E907-S9), as a run's summary starts with it. */
const ROW_CODE = /^[A-Z][A-Z0-9]*-[A-Z0-9-]*\d[A-Za-z0-9-]*$/;

/** the first row code anywhere in a text (a ledger row: never an ask code, never an epic). */
const ROW_CODE_IN = /\b(?!EPIC-)([A-Z][A-Z0-9]*-[SCT]\d+)\b/;

/**
 * the ticket a run works: the one the console launched it on, else (a child run, dispatched by a manager) the row its
 * dispatch request named (`clientRequestId` `<row>-run_<parent>`, the surest), else the row code its summary starts with, or, when the summary opens `Objective: <name>: ...` (every report's opening line), the first
 * row code after it: the step 6, 7 and 9 runs of 13 Dec reported so and were missed. Each summary given is tried in turn
 * (the run's starting one names its row before the report replaces it). A top-level wake works no ticket of its own.
 */
export function ticketOfRun(x: {
  launchTicket?: string | null;
  parentRunId?: string | null;
  requestId?: string | null;
  summary?: string | null;
  summaries?: (string | null | undefined)[];
}): string | undefined {
  if (x.launchTicket) return x.launchTicket;
  if (!x.parentRunId) return undefined;
  const asked = /^([A-Z][A-Z0-9]*-[A-Z0-9-]*\d[A-Za-z0-9]*)-run_/.exec(x.requestId ?? "");
  if (asked) return asked[1];
  for (const s of [...(x.summaries ?? []), x.summary]) {
    const text = (s ?? "").trim();
    const first = text.split(/\s+/)[0]?.replace(/[:,.;]+$/, "") ?? "";
    if (ROW_CODE.test(first)) return first;
    if (/^Objective:/i.test(text)) {
      const m = ROW_CODE_IN.exec(text);
      if (m) return m[1];
    }
  }
  return undefined;
}

/** worker runs (console-launched, or child runs naming their row) that ended since `since` with no work log row. */
export function workerRunsEndedSince(db: DB, since: string, limit = 200): { id: string; code: string; ended: string }[] {
  ensureWorkLog(db);
  let rows: { id: string; ticket: string | null; parent: string | null; req: string | null; summary: string | null; ended: string }[];
  try {
    rows = db
      .prepare(
        `SELECT r.id AS id, w.ticket AS ticket, r.parent_run_id AS parent, r.client_request_id AS req, r.summary AS summary, r.ended_at AS ended
           FROM runs r LEFT JOIN cycle_worker_launch w ON w.run_id = r.id
          WHERE r.ended_at IS NOT NULL AND r.ended_at >= ? AND (w.ticket IS NOT NULL OR r.parent_run_id IS NOT NULL)
            AND NOT EXISTS (SELECT 1 FROM work_log l WHERE l.run_id = r.id)
          ORDER BY r.ended_at LIMIT ?`,
      )
      .all(since, limit) as typeof rows;
  } catch {
    return []; // a database with no runs or no worker launches table yet
  }
  const out: { id: string; code: string; ended: string }[] = [];
  for (const r of rows) {
    const code = ticketOfRun({ launchTicket: r.ticket, parentRunId: r.parent, requestId: r.req, summary: r.summary });
    if (code) out.push({ id: r.id, code, ended: r.ended });
  }
  return out;
}

/**
 * the work log fields a run's finishing PATCH may carry (`workLog: {...}`); the console fills the rest from the run
 * (what it did from its summary, what it made from the links in it). `continuations` and `answers` from older briefs
 * are still accepted and ignored: the continuations table is retired.
 */
export const workLogPatch = z
  .object({
    done: z.string().max(2_000).optional(),
    made: z.array(z.string().max(500)).max(20).optional(),
    needsHim: z.string().max(1_000).optional(),
    chapters: z.array(z.string().max(200)).max(20).optional(),
    /** the answer now on the ticket's objective, when this run changed it: code writes it into where we are. */
    answer: z.string().max(1_000).optional(),
    continuations: z.array(z.unknown()).max(10).optional(),
    answers: z.array(z.unknown()).max(20).optional(),
  })
  .strict();
export type WorkLogPatch = z.infer<typeof workLogPatch>;

/**
 * what code fills from a run's one row when its report left it out: the run summary (`<row> <done>`), one outcome
 * (delivered with its first link when it made something, else other; none for a failed run), and the ticket's evidence line.
 */
export function filledFromLog(e: Pick<WorkLogRow, "code" | "outcome" | "done" | "made" | "needsHim" | "failed">): {
  summary: string;
  outcomes: { kind: "delivered" | "other"; text: string; row: string; link?: string }[];
  evidence: string;
} {
  const done = e.done.replace(/\s+/g, " ").trim();
  const text = (done.startsWith(e.code) ? done.slice(e.code.length).replace(/^[:\s]+/, "") : done).slice(0, 400);
  const link = e.made.find((m) => /^https?:\/\//.test(m));
  const outcomes =
    e.failed || e.outcome === "failed" || text.length < 3 ? [] : [{ kind: link ? ("delivered" as const) : ("other" as const), text, row: e.code, ...(link ? { link } : {}) }];
  const evidence = `work log (${e.outcome}): ${text.slice(0, 240)}${e.made.length ? ` | made: ${e.made.slice(0, 3).join(" ")}` : ""}${e.needsHim ? ` | needs him: ${e.needsHim.slice(0, 120)}` : ""}`;
  return { summary: `${e.code} ${text}`.slice(0, 8_000), outcomes, evidence };
}

/** links in a run's summary and outcomes: what it made. */
export function linksIn(...texts: (string | undefined)[]): string[] {
  const out = new Set<string>();
  for (const t of texts) for (const m of (t ?? "").matchAll(/https?:\/\/[^\s)\]"'>]+/g)) out.add(m[0].replace(/[.,;:]+$/, ""));
  return [...out].slice(0, 20);
}
