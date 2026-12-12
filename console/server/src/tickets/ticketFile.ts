import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import type { DB } from "../db.js";
import { backfillRounds, ensureTicketQueue } from "./ticketQueue.js";
import { ensureLibrarian } from "./librarian.js";
import { ensureWorkLog } from "./workLog.js";

/**
 * E948-S294 iteration 4: the ticket table saved as a SQLite file inside the home repo (the owner, vn_7ece2820, 7 Dec
 * 23:10Z: "so long as the database itself lives in the repo as a SQLite, then it's not such a problem, because then it
 * means that we can re-bootstrap this, and all the information is in the repo").
 *
 * `<home repo>/data/tickets/tickets.db` (a fixed contract: scripts read it): a plain SQLite file in rollback-journal mode
 * (one file is the whole database; Python opens it read-only) holding
 *   - ticket_queue: every column of the console's table, every row but the TEST canary's, ORDER BY key;
 *   - ticket_queue_events: those rows' events, ORDER BY key, at;
 *   - meta(key, value): schema 1, saved_at, records, open, source console;
 *   - work_log and work_continuation (the blueprint's build step 4): every run's work log row and its continuations;
 *   - librarian_ruling and librarian_ticket (step 5): every intake ruling, each ticket's objectives and evidence.
 * Built in a temp file beside it and renamed over it. Iteration 5 (vn_1e93629b, 8 Dec: "I think we should commit the
 * database as soon as ... the worker is done"): saved at the next watcher tick (within a minute) after any ticket changed
 * state (a worker started or finished, a card reached his inbox, a ticket closed); a move with no state change (a deadline,
 * a retry count, a row's text) waits at most TICKET_FILE_MIN_GAP_MS (15 min) or rides with the next state change.
 * One writer only: the console, one save at a time, inside the checkout's git lock on a checkout synced with origin. Before
 * it writes, it looks whether the file there is still its own last save; if anyone else changed it, the tickets it lacks
 * are merged in first, so the commit adds only the console's delta (his "integrate the change before recommitting"). Committed alone (that one path, `--no-verify`) and pushed by the console's spine writer (its guards, the
 * checkout's git lock, its own clone, the push and its undo on a failed push). A console whose own table is empty imports
 * the file at start (bootstrap).
 */

export const TICKET_FILE_REL = "data/tickets/tickets.db";
export const TICKET_FILE_SCHEMA = "1";
export const TICKET_FILE_MIN_GAP_MS = Number(process.env.TICKET_FILE_MIN_GAP_MS ?? 15 * 60_000);
/** a failed save (a refused push) is tried again after this long. */
export const TICKET_FILE_RETRY_MS = 5 * 60_000;
/** a state change saves at the next tick: at most one commit a minute however many tickets moved in it. */
export const TICKET_FILE_STATE_GAP_MS = Number(process.env.TICKET_FILE_STATE_GAP_MS ?? 60_000);

/** the row codes a commit message must not carry (the repo's hooks read a code as "this commit is that row's"). */
export const ROW_CODE_IN = /\b(?!EPIC-)[A-Z][A-Z0-9]*-[A-Z]{0,2}\d+\b/;

const columnsOf = (db: DB, table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string; type: string; notnull: number; dflt_value: string | null; pk: number }[]);

/**
 * a cheap fingerprint of the non-test rows and their events: count, newest updated_at, newest detail_at, events count,
 * newest event. The same on the console's table and on a file saved from it while nothing moved.
 */
export function movedMark(db: DB): string {
  const q = db.prepare("SELECT COUNT(*) n, IFNULL(MAX(updated_at), '') u, IFNULL(MAX(detail_at), '') d FROM ticket_queue WHERE test = 0").get() as { n: number; u: string; d: string };
  const e = db.prepare("SELECT COUNT(*) n, IFNULL(MAX(e.at), '') a FROM ticket_queue_events e JOIN ticket_queue q ON q.key = e.key WHERE q.test = 0").get() as { n: number; a: string };
  // the work log (blueprint step 4) moves the mark too, so its rows reach the repo file; a file saved before it has none
  let w = "";
  try {
    const l = db.prepare("SELECT COUNT(*) n, IFNULL(MAX(id), 0) m FROM work_log").get() as { n: number; m: number };
    const c = db.prepare("SELECT COUNT(*) n, SUM(state = 'open') o, IFNULL(SUM(escalated), 0) x FROM work_continuation").get() as { n: number; o: number | null; x: number };
    if (l.n || c.n) w = `|${l.n}.${l.m}.${c.n}.${c.o ?? 0}.${c.x}`;
    // the Librarian's rulings (blueprint step 5) move it too
    const r = db.prepare("SELECT COUNT(*) n, IFNULL(MAX(id), 0) m, IFNULL(SUM(open), 0) o FROM librarian_ruling").get() as { n: number; m: number; o: number };
    if (r.n) w += `|L${r.n}.${r.m}.${r.o}`;
  } catch {
    // no work log tables (a file saved before them, or a console that never made them)
  }
  return `${q.n}|${q.u}|${q.d}|${e.n}|${e.a}${w}`;
}

/** how many state changes (events) of non-test rows were logged after `since` (all of them with no earlier save). */
export function stateMovesSince(db: DB, since: string | undefined, afterEvent?: number): number {
  // a real change of state only (from_state IS NOT to_state: a new ticket counts; a missed deadline's retry note does not)
  const q = "SELECT COUNT(*) n FROM ticket_queue_events e JOIN ticket_queue q ON q.key = e.key WHERE q.test = 0 AND e.from_state IS NOT e.to_state";
  // after a save in this process: by the events' own ids (two moves in the save's own millisecond are never missed)
  if (afterEvent !== undefined) return (db.prepare(`${q} AND e.rowid > ?`).get(afterEvent) as { n: number }).n;
  return (since ? (db.prepare(`${q} AND e.at > ?`).get(since) as { n: number }) : (db.prepare(q).get() as { n: number })).n;
}

/** the newest event's id in the console's table (0 with none). */
export const lastEventId = (db: DB): number => (db.prepare("SELECT IFNULL(MAX(rowid), 0) n FROM ticket_queue_events").get() as { n: number }).n;

/** how many non-test rows moved after `since` (all of them when there is no earlier save). */
export function movedSince(db: DB, since: string | undefined): number {
  if (!since) return (db.prepare("SELECT COUNT(*) n FROM ticket_queue WHERE test = 0").get() as { n: number }).n;
  return (db.prepare("SELECT COUNT(*) n FROM ticket_queue WHERE test = 0 AND (updated_at > @s OR IFNULL(detail_at, '') > @s)").get({ s: since }) as { n: number }).n;
}

export interface SavedFile {
  records: number;
  open: number;
  savedAt: string;
  mark: string;
  /** the console's newest event id when the file was written. */
  eventId: number;
}

/**
 * write the file at `abs` from the console's table: a temp file beside it, renamed over it. Rollback journal (never WAL),
 * vacuumed; no -journal or -wal file is left. Synchronous: the rows and the fingerprint are one moment of the table.
 */
export function writeTicketFile(db: DB, abs: string, at: Date = new Date()): SavedFile {
  ensureTicketQueue(db);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = `${abs}.tmp-${process.pid}`;
  for (const f of [tmp, `${tmp}-journal`, `${tmp}-wal`, `${tmp}-shm`]) fs.rmSync(f, { force: true });
  const mark = movedMark(db);
  const eventId = lastEventId(db);
  const qCols = columnsOf(db, "ticket_queue");
  const eCols = columnsOf(db, "ticket_queue_events");
  const rows = db.prepare("SELECT * FROM ticket_queue WHERE test = 0 ORDER BY key").all() as Record<string, unknown>[];
  const events = db.prepare("SELECT e.* FROM ticket_queue_events e JOIN ticket_queue q ON q.key = e.key WHERE q.test = 0 ORDER BY e.key, e.at, e.rowid").all() as Record<string, unknown>[];
  ensureWorkLog(db);
  ensureLibrarian(db);
  const logTables = [
    ...["work_log", "work_continuation", "librarian_ruling"].map((name) => ({ name, cols: columnsOf(db, name), rows: db.prepare(`SELECT * FROM ${name} ORDER BY id`).all() as Record<string, unknown>[] })),
    { name: "librarian_ticket", cols: columnsOf(db, "librarian_ticket"), rows: db.prepare("SELECT * FROM librarian_ticket ORDER BY ticket").all() as Record<string, unknown>[] },
  ];
  const savedAt = at.toISOString();
  const open = rows.filter((r) => r.state !== "closed").length;
  const out = new Database(tmp);
  try {
    out.pragma("journal_mode = DELETE");
    const def = (cols: typeof qCols) =>
      cols.map((c) => `${c.name} ${c.type || "TEXT"}${c.pk ? " PRIMARY KEY" : ""}${c.notnull && !c.pk ? " NOT NULL" : ""}${c.dflt_value !== null ? ` DEFAULT ${c.dflt_value}` : ""}`).join(", ");
    out.exec(`CREATE TABLE ticket_queue (${def(qCols)})`);
    out.exec(`CREATE TABLE ticket_queue_events (${def(eCols)})`);
    out.exec("CREATE INDEX ticket_queue_events_key ON ticket_queue_events (key, at)");
    out.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)");
    for (const lt of logTables) out.exec(`CREATE TABLE ${lt.name} (${def(lt.cols)})`);
    const insQ = out.prepare(`INSERT INTO ticket_queue (${qCols.map((c) => c.name).join(", ")}) VALUES (${qCols.map((c) => `@${c.name}`).join(", ")})`);
    const insE = out.prepare(`INSERT INTO ticket_queue_events (${eCols.map((c) => c.name).join(", ")}) VALUES (${eCols.map((c) => `@${c.name}`).join(", ")})`);
    const insM = out.prepare("INSERT INTO meta (key, value) VALUES (?, ?)");
    out.transaction(() => {
      for (const r of rows) insQ.run(r);
      for (const e of events) insE.run(e);
      for (const lt of logTables) {
        const ins = out.prepare(`INSERT INTO ${lt.name} (${lt.cols.map((c) => c.name).join(", ")}) VALUES (${lt.cols.map((c) => `@${c.name}`).join(", ")})`);
        for (const r of lt.rows) ins.run(r);
      }
      insM.run("schema", TICKET_FILE_SCHEMA);
      insM.run("saved_at", savedAt);
      insM.run("records", String(rows.length));
      insM.run("open", String(open));
      insM.run("source", "console");
    })();
    out.exec("VACUUM");
  } finally {
    out.close();
  }
  fs.renameSync(tmp, abs);
  for (const f of [`${tmp}-journal`, `${tmp}-wal`, `${tmp}-shm`]) fs.rmSync(f, { force: true });
  return { records: rows.length, open, savedAt, mark, eventId };
}

/** the file's meta and fingerprint, or undefined when it is missing or unreadable. */
export function readTicketFileMeta(abs: string): { savedAt?: string; records: number; open: number; mark: string } | undefined {
  if (!fs.existsSync(abs)) return undefined;
  let f: DB | undefined;
  try {
    f = new Database(abs, { readonly: true, fileMustExist: true });
    const meta = new Map((f.prepare("SELECT key, value FROM meta").all() as { key: string; value: string }[]).map((m) => [m.key, m.value]));
    return { ...(meta.get("saved_at") ? { savedAt: meta.get("saved_at")! } : {}), records: Number(meta.get("records") ?? 0), open: Number(meta.get("open") ?? 0), mark: movedMark(f) };
  } catch {
    return undefined;
  } finally {
    f?.close();
  }
}

/**
 * his "we can re-bootstrap this": a console whose own table holds no non-test row imports every row and event of the
 * repo file (INSERT OR IGNORE, the columns both sides have). A table with any non-test row is never touched. Returns how
 * many tickets it imported (0: nothing to do).
 */
export function bootstrapFromFile(db: DB, abs: string): number {
  ensureTicketQueue(db);
  const have = (db.prepare("SELECT COUNT(*) n FROM ticket_queue WHERE test = 0").get() as { n: number }).n;
  if (have > 0) return 0;
  return mergeMissingFromFile(db, abs);
}

/**
 * the tickets of the repo file the console's table does not hold yet, with their events, imported (INSERT OR IGNORE: a
 * ticket the console holds keeps its own record, the console's table being the live one). Used at start on an empty
 * table and before each save when someone else changed the file. Returns how many tickets it imported.
 */
export function mergeMissingFromFile(db: DB, abs: string): number {
  ensureTicketQueue(db);
  if (!fs.existsSync(abs)) return 0;
  const f = new Database(abs, { readonly: true, fileMustExist: true });
  try {
    const mine = new Set(columnsOf(db, "ticket_queue").map((c) => c.name));
    const qCols = columnsOf(f, "ticket_queue").map((c) => c.name).filter((c) => mine.has(c));
    const mineE = new Set(columnsOf(db, "ticket_queue_events").map((c) => c.name));
    const eCols = columnsOf(f, "ticket_queue_events").map((c) => c.name).filter((c) => mineE.has(c));
    const rows = f.prepare(`SELECT ${qCols.join(", ")} FROM ticket_queue WHERE test = 0 ORDER BY key`).all() as Record<string, unknown>[];
    const events = f.prepare(`SELECT ${eCols.join(", ")} FROM ticket_queue_events ORDER BY key, at, rowid`).all() as Record<string, unknown>[];
    const insQ = db.prepare(`INSERT OR IGNORE INTO ticket_queue (${qCols.join(", ")}) VALUES (${qCols.map((c) => `@${c}`).join(", ")})`);
    const insE = db.prepare(`INSERT INTO ticket_queue_events (${eCols.join(", ")}) VALUES (${eCols.map((c) => `@${c}`).join(", ")})`);
    let n = 0;
    db.transaction(() => {
      // only the rows just imported get the file's events (a row that was there already keeps its own log)
      const keys = new Set<string>();
      for (const r of rows) if (insQ.run(r).changes) (n++, keys.add(r.key as string));
      for (const e of events) if (keys.has(e.key as string)) insE.run(e);
    })();
    // E948-S148: a file saved before rounds were counted: each imported ticket's round from its events
    if (n) backfillRounds(db);
    return n;
  } finally {
    f.close();
  }
}

/** what the saver's commit step gets: write the file into the checkout it is given, then commit that one path. */
export interface TicketFileCommit {
  rel: string;
  msg: string;
  body: string;
  /** writes the file under `repoDir` (the checkout the commit is made in); called once, inside the checkout's lock. */
  write: (repoDir: string) => SavedFile;
}
export type TicketFileCommitter = (c: TicketFileCommit) => Promise<{ ok: boolean; sha?: string; reason?: string }>;

export interface TicketFileStatus {
  path: string;
  savedAt: string | null;
  records: number | null;
  commit: string | null;
  /** rows moved since the last save. */
  pendingMoves: boolean;
  /** state changes waiting for the next tick's save. */
  pendingStateMoves: number;
  /** quiet moves (no state change) are saved within this many minutes. */
  everyMin: number;
  /** a state change is saved within this many minutes (the watcher's tick). */
  stateEveryMin: number;
  /** the last time the file in the repo was not the console's own last save, and what was merged in. */
  lastForeign?: { at: string; merged: number };
  enabled: boolean;
  lastError?: string;
}

export interface TicketFileSaverOptions {
  db: DB;
  /** off: status says so, nothing is ever written. */
  enabled: boolean;
  /** the repo-relative path (data/tickets/tickets.db). */
  rel?: string;
  /** the file as the home checkout holds it now (its meta seeds the last save after a restart); undefined = unknown. */
  current?: () => string | undefined;
  /** write + commit + push (production: the spine writer's scaffold, verify off). */
  commit: TicketFileCommitter;
  minGapMs?: number;
  stateGapMs?: number;
  now?: () => Date;
  log?: (m: string) => void;
}

/**
 * the saver: `maybeSave()` (called after each watcher tick) costs one clock compare while inside the gap, one
 * fingerprint query after it, and writes + commits only when a row moved.
 */
export function createTicketFileSaver(o: TicketFileSaverOptions) {
  const rel = o.rel ?? TICKET_FILE_REL;
  const gap = o.minGapMs ?? TICKET_FILE_MIN_GAP_MS;
  const stateGap = o.stateGapMs ?? TICKET_FILE_STATE_GAP_MS;
  const now = () => (o.now?.() ?? new Date()).getTime();
  const log = o.log ?? ((m: string) => console.log(m));
  let last: { at: number; savedAt?: string; records?: number; mark?: string; sha?: string; eventId?: number } | undefined;
  let tried = 0;
  let lastError: string | undefined;
  let lastForeign: { at: string; merged: number } | undefined;
  let running: Promise<SaveResult> | undefined;
  let seeded = false;

  /** after a restart: the file the checkout holds is the last save (its fingerprint says whether anything moved since). */
  function seed() {
    if (seeded) return;
    seeded = true;
    const abs = o.current?.();
    const m = abs ? readTicketFileMeta(abs) : undefined;
    if (m) last = { at: m.savedAt ? Date.parse(m.savedAt) : 0, ...(m.savedAt ? { savedAt: m.savedAt } : {}), records: m.records, mark: m.mark };
  }

  async function save(): Promise<SaveResult> {
    seed();
    const t = now();
    const since = Math.max(last?.at ?? 0, tried);
    // a state change (a worker done, a card in his inbox, a close) saves at the next tick; a quiet move waits the long gap.
    // A save starts both gaps again; a failed try is tried again after 5 minutes (never a commit attempt every minute).
    if (since + stateGap > t) return { saved: false, why: "inside the gap" };
    if (lastError && tried + Math.min(gap, TICKET_FILE_RETRY_MS) > t) return { saved: false, why: "inside the gap" };
    const mark = movedMark(o.db);
    if (last?.mark === mark) return { saved: false, why: "nothing moved" };
    const states = stateMovesSince(o.db, last?.savedAt, last?.eventId);
    if (!states && since + gap > t) return { saved: false, why: "only quiet moves, inside the gap" };
    tried = t;
    const moved = movedSince(o.db, last?.savedAt);
    const open = (o.db.prepare("SELECT COUNT(*) n FROM ticket_queue WHERE test = 0 AND state != 'closed'").get() as { n: number }).n;
    let saved: SavedFile | undefined;
    const r = await o
      .commit({
        rel,
        msg: saveMessage(moved, open),
        body: `The console's ticket table (${rel}): every ticket but the TEST canary's, with its events, saved for search and re-bootstrap. Written only by the console.`,
        write: (repoDir) => {
          const abs = path.join(repoDir, rel);
          // one writer, but never blind: the file in the synced checkout should be our own last save. If anyone else
          // changed it, the tickets we lack are merged in first, so this commit carries only our delta on top.
          const there = last?.mark ? readTicketFileMeta(abs) : undefined;
          if (there && (there.mark !== last?.mark || there.savedAt !== last?.savedAt)) {
            const merged = mergeMissingFromFile(o.db, abs);
            lastForeign = { at: new Date(now()).toISOString(), merged };
            log(`ticket table: ${rel} was changed outside the console since its last save; ${merged} missing tickets merged in before saving`);
          }
          return (saved = writeTicketFile(o.db, abs, new Date(now())));
        },
      })
      .catch((e: Error) => ({ ok: false, reason: e.message }) as { ok: boolean; sha?: string; reason?: string });
    if (!r.ok || !saved) {
      lastError = (r.reason ?? "the file was not written").slice(0, 300);
      log(`ticket table: save to ${rel} failed (${lastError}); again in ${Math.round(gap / 60_000)} min`);
      return { saved: false, why: lastError };
    }
    lastError = undefined;
    last = { at: t, savedAt: saved.savedAt, records: saved.records, mark: saved.mark, eventId: saved.eventId, ...(r.sha ? { sha: r.sha } : {}) };
    log(`ticket table: saved ${saved.records} tickets (${moved} moved, ${saved.open} open) to ${rel}${r.sha ? ` in ${r.sha}` : ""}`);
    return { saved: true, records: saved.records, open: saved.open, moved, ...(r.sha ? { sha: r.sha } : {}) };
  }

  function maybeSave(): Promise<SaveResult> {
    if (!o.enabled) return Promise.resolve({ saved: false, why: "off" });
    if (running) return running;
    running = save().finally(() => (running = undefined));
    return running;
  }

  function status(): TicketFileStatus {
    if (o.enabled) seed();
    let pending = false;
    try {
      pending = o.enabled && last?.mark !== movedMark(o.db);
    } catch {
      pending = false;
    }
    return {
      path: rel,
      savedAt: last?.savedAt ?? null,
      records: last?.records ?? null,
      commit: last?.sha ?? null,
      pendingMoves: pending,
      pendingStateMoves: o.enabled && last ? safe(() => stateMovesSince(o.db, last?.savedAt, last?.eventId)) : 0,
      everyMin: Math.round(gap / 60_000),
      stateEveryMin: Math.max(1, Math.round(stateGap / 60_000)),
      ...(lastForeign ? { lastForeign } : {}),
      enabled: o.enabled,
      ...(lastError ? { lastError } : {}),
    };
  }

  return { maybeSave, status };
}

function safe(f: () => number): number {
  try {
    return f();
  } catch {
    return 0;
  }
}

export type SaveResult = { saved: true; records: number; open: number; moved: number; sha?: string } | { saved: false; why: string };

/** the commit message of a save: counts only, never a row code. */
export function saveMessage(moved: number, open: number): string {
  return `Ticket table saved: ${moved} moved, ${open} open (console)`;
}
