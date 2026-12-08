import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import type { DB } from "../db.js";
import { ensureTicketQueue } from "./ticketQueue.js";

/**
 * E948-S294 iteration 4: the ticket table saved as a SQLite file inside the home repo (the owner, vn_7ece2820, 7 Dec
 * 23:10Z: "so long as the database itself lives in the repo as a SQLite, then it's not such a problem, because then it
 * means that we can re-bootstrap this, and all the information is in the repo").
 *
 * `<home repo>/data/tickets/tickets.db` (a fixed contract: scripts read it): a plain SQLite file in rollback-journal mode
 * (one file is the whole database; Python opens it read-only) holding
 *   - ticket_queue: every column of the console's table, every row but the TEST canary's, ORDER BY key;
 *   - ticket_queue_events: those rows' events, ORDER BY key, at;
 *   - meta(key, value): schema 1, saved_at, records, open, source console.
 * Built in a temp file beside it and renamed over it. Saved at most every TICKET_FILE_MIN_GAP_MS (15 min), and only when
 * a row moved; committed alone (that one path, `--no-verify`) and pushed by the console's spine writer (its guards, the
 * checkout's git lock, its own clone, the push and its undo on a failed push). A console whose own table is empty imports
 * the file at start (bootstrap).
 */

export const TICKET_FILE_REL = "data/tickets/tickets.db";
export const TICKET_FILE_SCHEMA = "1";
export const TICKET_FILE_MIN_GAP_MS = Number(process.env.TICKET_FILE_MIN_GAP_MS ?? 15 * 60_000);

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
  return `${q.n}|${q.u}|${q.d}|${e.n}|${e.a}`;
}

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
  const qCols = columnsOf(db, "ticket_queue");
  const eCols = columnsOf(db, "ticket_queue_events");
  const rows = db.prepare("SELECT * FROM ticket_queue WHERE test = 0 ORDER BY key").all() as Record<string, unknown>[];
  const events = db.prepare("SELECT e.* FROM ticket_queue_events e JOIN ticket_queue q ON q.key = e.key WHERE q.test = 0 ORDER BY e.key, e.at, e.rowid").all() as Record<string, unknown>[];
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
    const insQ = out.prepare(`INSERT INTO ticket_queue (${qCols.map((c) => c.name).join(", ")}) VALUES (${qCols.map((c) => `@${c.name}`).join(", ")})`);
    const insE = out.prepare(`INSERT INTO ticket_queue_events (${eCols.map((c) => c.name).join(", ")}) VALUES (${eCols.map((c) => `@${c.name}`).join(", ")})`);
    const insM = out.prepare("INSERT INTO meta (key, value) VALUES (?, ?)");
    out.transaction(() => {
      for (const r of rows) insQ.run(r);
      for (const e of events) insE.run(e);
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
  return { records: rows.length, open, savedAt, mark };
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
  if (have > 0 || !fs.existsSync(abs)) return 0;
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
      for (const r of rows) n += insQ.run(r).changes;
      // the events of the rows just imported (a row that was there already keeps its own log)
      const keys = new Set(rows.map((r) => r.key as string));
      for (const e of events) if (keys.has(e.key as string)) insE.run(e);
    })();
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
  everyMin: number;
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
  const now = () => (o.now?.() ?? new Date()).getTime();
  const log = o.log ?? ((m: string) => console.log(m));
  let last: { at: number; savedAt?: string; records?: number; mark?: string; sha?: string } | undefined;
  let tried = 0;
  let lastError: string | undefined;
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
    // at most once a gap: a save (or a failed try) starts the gap again
    if (Math.max(last?.at ?? 0, tried) + gap > t) return { saved: false, why: "inside the gap" };
    const mark = movedMark(o.db);
    if (last?.mark === mark) return { saved: false, why: "nothing moved" };
    tried = t;
    const moved = movedSince(o.db, last?.savedAt);
    const open = (o.db.prepare("SELECT COUNT(*) n FROM ticket_queue WHERE test = 0 AND state != 'closed'").get() as { n: number }).n;
    let saved: SavedFile | undefined;
    const r = await o
      .commit({
        rel,
        msg: saveMessage(moved, open),
        body: `The console's ticket table (${rel}): every ticket but the TEST canary's, with its events, saved for search and re-bootstrap. Written only by the console.`,
        write: (repoDir) => (saved = writeTicketFile(o.db, path.join(repoDir, rel), new Date(now()))),
      })
      .catch((e: Error) => ({ ok: false, reason: e.message }) as { ok: boolean; sha?: string; reason?: string });
    if (!r.ok || !saved) {
      lastError = (r.reason ?? "the file was not written").slice(0, 300);
      log(`ticket table: save to ${rel} failed (${lastError}); again in ${Math.round(gap / 60_000)} min`);
      return { saved: false, why: lastError };
    }
    lastError = undefined;
    last = { at: t, savedAt: saved.savedAt, records: saved.records, mark: saved.mark, ...(r.sha ? { sha: r.sha } : {}) };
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
      everyMin: Math.round(gap / 60_000),
      enabled: o.enabled,
      ...(lastError ? { lastError } : {}),
    };
  }

  return { maybeSave, status };
}

export type SaveResult = { saved: true; records: number; open: number; moved: number; sha?: string } | { saved: false; why: string };

/** the commit message of a save: counts only, never a row code. */
export function saveMessage(moved: number, open: number): string {
  return `Ticket table saved: ${moved} moved, ${open} open (console)`;
}
