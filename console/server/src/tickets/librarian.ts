import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { DB } from "../db.js";
import { topicPage, urlsIn } from "../inbox/sameTopic.js";
import { candidates, type QueueTicket, requestIdsIn, type TicketQueue } from "./ticketQueue.js";

/**
 * The blueprint's build step 5 (docs/blueprint/README.md, "A request's path, and the Librarian"): the Librarian at intake,
 * one ticket per subject. The owner, 9 Dec: "we cannot have a knowledge base that has contradicting information ... is this
 * dedupe guy also like a coherence guy?"; his yes on the gap plans, 12 Dec ("Yes: dispatch them in order").
 *
 * Every request (his voice note, chat line or card note, and every ticket the team makes) gets one ruling per point before
 * a ticket exists, and the ruling is applied to the one ticket queue at once:
 *   joins T       T's next round starts with these words: urgency only goes up, every evidence link stays, the round is
 *                 named from the newest words, the objectives add up; never a second ticket
 *   supersedes C  C closes before anyone starts on it; the new ticket says what it replaced
 *   new           one new ticket, filed at the request's own date (an old note enters as old), under its objectives (a
 *                 one-off gets one of its own)
 *   clarify       work waits; one plain question to him, never two at a time on one objective
 *
 * Meaning is read by an agent (the desk's pass hands its `reading`); code holds what no reading may break:
 *   - a request already ruled keeps its ruling: one request, one ticket (F25, F66)
 *   - a failed transcription is a question to him and a recorded failure, never a draft (F04)
 *   - a note on a card he already answered is a new subject, never a hidden join (F23)
 *   - one open ticket per requirement (`Req: R<n>`), for every way in (F61, F63); `topicOf` hands the same rule to the queue
 *   - a request id already on an open ticket joins it; the same page joins its ticket (F26); with no reading, a match by
 *     named things or words joins only inside one objective (F60, F67)
 * Rulings ride in the ticket table's repo file (data/tickets/tickets.db), so the repo stays the record (root L-45).
 */

export type RulingKind = "joins" | "supersedes" | "new" | "clarify";

export interface IntakePoint {
  /** the request id (vn_/ch_/call_), or `row:<code>` for a ticket the team makes. */
  request: string;
  words: string;
  /** when the request was made: its own date, never the intake minute. */
  at: string;
  by: "him" | "team";
  repo: string;
  /** the row code the desk writes for a new subject. */
  code?: string;
  title?: string;
  spine?: string;
  objectives?: string[];
  urgent?: boolean;
  /** result links to keep on the one card. */
  evidence?: string[];
  /** the page it is about. */
  link?: string;
  /** the ticket whose card this note sits on. */
  onCard?: string;
  transcript?: "ok" | "failed";
  /** the agent's reading for meaning. */
  reading?: { kind: RulingKind; target?: string; why: string; question?: string };
}

export interface Ruling {
  id: number;
  request: string;
  kind: RulingKind;
  /** the ticket it lands on (joins, supersedes, new). */
  target?: string;
  /** the card it replaced (supersedes). */
  replaced?: string;
  objectives: string[];
  why: string;
  by: "him" | "team";
  at: string;
  requestAt: string;
  old: boolean;
  question?: string;
  /** a clarify waits on his answer while open. */
  open: boolean;
}

interface RulingRow {
  id: number;
  request: string;
  kind: RulingKind;
  target: string | null;
  replaced: string | null;
  objectives: string;
  why: string;
  by: "him" | "team";
  at: string;
  request_at: string;
  old: number;
  question: string | null;
  open: number;
}

/** older than this when it reaches intake, a request enters as old. */
export const OLD_AFTER_MS = 24 * 60 * 60_000;

export function ensureLibrarian(db: DB): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS librarian_ruling (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      request TEXT NOT NULL,
      kind TEXT NOT NULL,
      target TEXT,
      replaced TEXT,
      objectives TEXT NOT NULL DEFAULT '[]',
      why TEXT NOT NULL DEFAULT '',
      by TEXT NOT NULL DEFAULT 'him',
      at TEXT NOT NULL,
      request_at TEXT NOT NULL,
      old INTEGER NOT NULL DEFAULT 0,
      question TEXT,
      open INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS librarian_ruling_request ON librarian_ruling (request);
    CREATE TABLE IF NOT EXISTS librarian_ticket (
      ticket TEXT PRIMARY KEY,
      objectives TEXT NOT NULL DEFAULT '[]',
      evidence TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL
    );
  `);
}

/** the requirement a row names (`Req: R12`, `Req: R2b`, `Req: R8/packager` → R8). */
export function reqOf(title: string | undefined): string | undefined {
  return /\bReq:\s*(R\d+[a-z]?)\b/.exec(title ?? "")?.[1];
}

/** a one-off's own objective, from the first three words of its subject (so one hunt is one objective). */
export function oneOffObjective(title: string): string {
  return `one-off: ${title.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((w) => w.length >= 3).slice(0, 3).join(" ")}`;
}

const json = <T>(s: string | null | undefined, d: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : d;
  } catch {
    return d;
  }
};
const uniq = (xs: string[]) => [...new Set(xs.filter(Boolean))];
const pageOf = (u: string | undefined) => topicPage(u);
const date = (iso: string) => {
  const d = new Date(iso);
  return `${d.getUTCDate()} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()]}`;
};

export type Librarian = ReturnType<typeof createLibrarian>;

/**
 * The one judge (Req: R16) of his words, scripts/librarian.py, with its one ruled-out list (each
 * objective's Requirements `## Ruled out` lines). `back`: the words offer what he ruled out; `clarify`: they drop what he
 * keeps in play; `save`: nothing contradicts.
 */
export type WordsJudge = (words: string, objectives: string[]) => { kind: "save" | "back" | "clarify"; why: string } | undefined;

/** the one judge, run from the home checkout: `python3 scripts/librarian.py judge --json` (about 0.1 s, held at 5 s). */
export function scriptJudge(home: () => string | undefined, python = "python3"): WordsJudge {
  return (words, objectives) => {
    const dir = home();
    const script = dir ? path.join(dir, "scripts", "librarian.py") : "";
    if (!dir || !objectives.length || !fs.existsSync(script)) return undefined;
    const r = spawnSync(python, [script, "judge", "--json", ...objectives.flatMap((x) => ["--objective", x]), words.slice(0, 4000)], { cwd: dir, timeout: 5_000, encoding: "utf8" });
    try {
      const v = JSON.parse(String(r.stdout ?? "").trim().split("\n").pop() ?? "");
      return v && typeof v.kind === "string" ? v : undefined;
    } catch {
      return undefined;
    }
  };
}

export function createLibrarian(db: DB, queue0: TicketQueue | undefined, o: { now?: () => Date; judge?: WordsJudge } = {}) {
  ensureLibrarian(db);
  let queue = queue0;
  const now = () => o.now?.() ?? new Date();
  const q = () => {
    if (!queue) throw new Error("the Librarian has no ticket queue attached");
    return queue;
  };
  const toRuling = (r: RulingRow): Ruling => ({
    id: r.id,
    request: r.request,
    kind: r.kind,
    ...(r.target ? { target: r.target } : {}),
    ...(r.replaced ? { replaced: r.replaced } : {}),
    objectives: json<string[]>(r.objectives, []),
    why: r.why,
    by: r.by,
    at: r.at,
    requestAt: r.request_at,
    old: !!r.old,
    ...(r.question ? { question: r.question } : {}),
    open: !!r.open,
  });
  const ticketRow = (key: string) => db.prepare("SELECT * FROM librarian_ticket WHERE ticket = ?").get(key) as { ticket: string; objectives: string; evidence: string } | undefined;
  const objectivesOf = (key: string): string[] => json<string[]>(ticketRow(key)?.objectives, []);
  const evidenceOf = (key: string): string[] => json<string[]>(ticketRow(key)?.evidence, []);
  const keep = (key: string, objectives: string[], evidence: string[]) => {
    const had = ticketRow(key);
    db.prepare("INSERT INTO librarian_ticket (ticket, objectives, evidence, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(ticket) DO UPDATE SET objectives = excluded.objectives, evidence = excluded.evidence, updated_at = excluded.updated_at").run(
      key,
      JSON.stringify(uniq([...json<string[]>(had?.objectives, []), ...objectives])),
      JSON.stringify(uniq([...json<string[]>(had?.evidence, []), ...evidence])),
      now().toISOString(),
    );
  };
  const record = (p: IntakePoint, r: Omit<Ruling, "id" | "request" | "by" | "at" | "requestAt" | "old" | "open"> & { old: boolean; open?: boolean }): Ruling => {
    const info = db
      .prepare("INSERT INTO librarian_ruling (request, kind, target, replaced, objectives, why, by, at, request_at, old, question, open) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(p.request, r.kind, r.target ?? null, r.replaced ?? null, JSON.stringify(r.objectives), r.why.slice(0, 500), p.by, now().toISOString(), p.at, r.old ? 1 : 0, r.question ?? null, r.open ? 1 : 0);
    return toRuling(db.prepare("SELECT * FROM librarian_ruling WHERE id = ?").get(info.lastInsertRowid) as RulingRow);
  };
  const openTickets = (): QueueTicket[] => q().list({ open: true }).filter((t) => !t.test);
  /** an open ticket's topic key, set when it has none, so the queue's own fold lands the next row on it. */
  const topicKeyOf = (t: QueueTicket): string => {
    if (t.topic) return t.topic;
    const k = reqOf(t.title) ? `req:${reqOf(t.title)}` : `lib:${t.id}`;
    db.prepare("UPDATE ticket_queue SET topic = ? WHERE key = ? AND topic = ''").run(k, t.id);
    return k;
  };
  /** the open ticket of a requirement: its topic, else a title naming it, the oldest first. */
  const byReq = (req: string, open: QueueTicket[]) => open.find((t) => t.topic === `req:${req}`) ?? open.find((t) => reqOf(t.title) === req);
  const byRequest = (ids: string[], open: QueueTicket[]) => (ids.length ? open.find((t) => t.requestIds.some((x) => ids.includes(x))) : undefined);

  /**
   * the queue's topic key for a row the desk or a worker writes into a spine (every way in passes the Librarian): its
   * requirement's, else that of the open ticket already holding its request. Rows of the team that name a requirement
   * stay apart by requirement, even when one request of his dispatched them all.
   */
  function topicOf(r: { repo: string; code: string; title: string; words?: string; req?: string }): string {
    if (!queue) return "";
    const open = openTickets().filter((t) => t.code !== r.code);
    // the ticket index cuts a row's title at "Core:", so the watcher hands its requirement apart
    const req = r.req || reqOf(r.title);
    if (req) {
      const t = byReq(req, open);
      return t ? topicKeyOf(t) : `req:${req}`;
    }
    const t = byRequest(requestIdsIn(r.title, r.words), open);
    return t ? topicKeyOf(t) : "";
  }

  /** which ticket the point lands on, and why (no side effects). */
  function decide(p: IntakePoint, open: QueueTicket[]): { kind: RulingKind; target?: QueueTicket; why: string; question?: string } {
    const req = reqOf(p.title);
    if (req) {
      const t = byReq(req, open);
      if (t) return { kind: "joins", target: t, why: `one open ticket per requirement: ${req} is ${t.code}` };
    }
    const ids = uniq([...(/^(?:vn|ch|call)_/.test(p.request) ? [p.request] : []), ...requestIdsIn(p.title, p.words)]);
    const held = byRequest(ids, open);
    if (held) return { kind: "joins", target: held, why: `its request is on ${held.code} already` };
    const reading = p.reading;
    if (reading) {
      if (reading.kind === "clarify") return { kind: "clarify", why: reading.why, question: reading.question ?? reading.why };
      if (reading.kind === "new") return { kind: "new", why: reading.why };
      const t = reading.target ? open.find((x) => x.id === reading.target || x.code === reading.target) : undefined;
      if (t) return { kind: reading.kind, target: t, why: reading.why };
    }
    const page = pageOf(p.link) ?? urlsIn(p.words).map(pageOf).find(Boolean);
    if (page) {
      const t = open.find((x) => evidenceOf(x.id).some((u) => pageOf(u) === page) || (x.cardLink && pageOf(x.cardLink) === page));
      if (t) return { kind: "joins", target: t, why: `one page, one card: ${page}` };
    }
    if (!reading) {
      const mine = p.objectives?.length ? p.objectives : undefined;
      for (const c of candidates({ title: p.title ?? p.words, words: p.words }, open, 5)) {
        const t = open.find((x) => x.id === c.ticket.id)!;
        const theirs = objectivesOf(t.id);
        const oneOff = !mine && theirs.some((x) => x.startsWith("one-off: "));
        if (oneOff || (mine && theirs.some((x) => mine.includes(x)))) return { kind: "joins", target: t, why: `the same subject (${c.why})` };
      }
    }
    return { kind: "new", why: reading?.why ?? "a new subject" };
  }

  /** the one ruling of one point, applied to the queue at once. */
  function rule(p: IntakePoint): Ruling {
    const before = db.prepare("SELECT * FROM librarian_ruling WHERE request = ? AND kind != 'clarify' ORDER BY id LIMIT 1").get(p.request) as RulingRow | undefined;
    if (before) return toRuling(before);
    const t = now().getTime();
    const at = Number.isFinite(Date.parse(p.at)) ? Math.min(Date.parse(p.at), t) : t;
    const old = t - at > OLD_AFTER_MS;
    if (p.transcript === "failed") {
      const had = db.prepare("SELECT * FROM librarian_ruling WHERE request = ? AND kind = 'clarify' ORDER BY id LIMIT 1").get(p.request) as RulingRow | undefined;
      if (had) return toRuling(had);
      return record(p, { kind: "clarify", objectives: p.objectives ?? [], why: "transcription failed", question: `Your note of ${date(new Date(at).toISOString())} could not be transcribed. Can you send it again or type it?`, old, open: true });
    }
    const open = openTickets();
    let d = decide(p, open);
    // a note on a card he already answered is a new subject, never a hidden join
    if (p.onCard) {
      const card = q().get(p.onCard);
      if (card && card.state !== "closed" && d.kind === "new" && !p.reading) d = { kind: "joins", target: card, why: `his note on its card ${card.code}` };
      if (card?.state === "closed" && d.target?.id === card.id) d = { kind: "new", why: `a note on ${card.code}, a card he answered: a new subject` };
    }
    const objectives = uniq([...(p.objectives ?? []), ...(d.target && d.kind === "joins" ? objectivesOf(d.target.id) : [])]);
    // R16: the one judge reads the words against the one ruled-out list of their objectives. His own words
    // that bring back what he ruled out: his newest word wins, the clash is named on the ticket. A team ticket that
    // offers it goes back to its worker with the reason.
    const v = d.kind !== "clarify" && objectives.length ? o.judge?.(p.words, objectives.filter((x) => !x.startsWith("one-off: "))) : undefined;
    const clash = v?.kind === "back" ? (p.by === "him" ? `his newest word wins over his older ruling: ${v.why.replace(/^it offers what he ruled out: /, "")}` : `sent back: ${v.why}. Drop it, or quote his newer word that brings it back`) : "";
    if (clash) d = { ...d, why: `${d.why} · ${clash}` };
    const note = (id: string) => clash && q().comment(id, { by: "librarian", text: clash[0].toUpperCase() + clash.slice(1) + "." });
    if (d.kind === "clarify") {
      // one ruling at a time per objective: a second question while one waits on him joins it
      const waiting = (db.prepare("SELECT * FROM librarian_ruling WHERE kind = 'clarify' AND open = 1 ORDER BY id").all() as RulingRow[]).find((r) => json<string[]>(r.objectives, []).some((x) => objectives.includes(x)));
      if (waiting) return toRuling(waiting);
      return record(p, { kind: "clarify", objectives, why: d.why, ...(d.question ? { question: d.question } : {}), old, open: true });
    }
    const urgent = !!p.urgent;
    const words = p.words.trim();
    const evidence = uniq([...(p.evidence ?? []), ...(p.link ? [p.link] : [])]);
    const iso = new Date(at).toISOString();
    if (d.kind === "joins" && d.target) {
      const into = d.target;
      const code = p.code ?? p.request.replace(/^row:/, "");
      q().file({ repo: into.repo, code, title: p.title ?? words, urgent, words, requestIds: requestIdsIn(p.request, p.title, words), topic: topicKeyOf(into), filedAt: iso });
      keep(into.id, objectives, evidence);
      if (old) q().comment(into.id, { by: "librarian", text: `An old note of ${date(iso)}, entered as old.` });
      note(into.id);
      return record(p, { kind: "joins", target: into.id, objectives: objectivesOf(into.id), why: d.why, old });
    }
    // new, or supersedes: one new ticket on its own date
    if (!p.code) return record(p, { kind: "clarify", objectives, why: "a new subject with no row to file it on", question: `Which ticket should "${words.slice(0, 80)}" go on?`, old, open: true });
    const own = objectives.length ? objectives : [oneOffObjective(p.title ?? words)];
    const req = reqOf(p.title);
    const filed = q().file({ repo: p.repo, code: p.code, ...(p.spine ? { spine: p.spine } : {}), title: p.title ?? words, urgent, words, requestIds: requestIdsIn(p.request, p.title, words), filedAt: iso, ...(req ? { topic: `req:${req}` } : {}) });
    keep(filed.id, own, evidence);
    if (old) q().comment(filed.id, { by: "librarian", text: `An old note of ${date(iso)}, entered as old.` });
    note(filed.id);
    if (d.kind === "supersedes" && d.target) {
      q().observe(d.target.id, { state: "closed", why: `superseded by ${p.code}: ${d.why}` });
      q().comment(filed.id, { by: "librarian", text: `This replaces ${d.target.code}: ${d.why}` });
      return record(p, { kind: "supersedes", target: filed.id, replaced: d.target.id, objectives: own, why: d.why, old });
    }
    return record(p, { kind: "new", target: filed.id, objectives: own, why: d.why, old });
  }

  /**
   * Blueprint step 5, iteration 2: a request of his that reached a ticket by any other way than the desk or a card note
   * gets its ruling here. 5 of 10 of his requests filed in 24 h (15 Dec) had none: every one sat on a row an objective
   * manager, a call's follow-up or a worker wrote straight into a spine, which the ticket watcher imports into the
   * queue (tickets/ticketWatch.ts) with his request ids and never handed to the Librarian. So each full watcher pass
   * hands them over (no new timer). The desk goes first: an id is ruled here only once it has waited `graceMs` with
   * none, so the desk's own placing (it knows when he spoke) wins whenever it comes. The queue already folded or kept the
   * row apart (its topic rules), so this records that, never files again:
   *   joins T   another open ticket filed before this one holds the request, or it came onto T with a folded row
   *   new T     the row was written for it
   * Returns how many it ruled.
   */
  const firstSeen = new Map<string, number>();
  function sweepFiled(o2: { days?: number; graceMs?: number } = {}): number {
    const t = now().getTime();
    const cut = new Date(t - (o2.days ?? 3) * 86_400_000).toISOString();
    const grace = o2.graceMs ?? 10 * 60_000;
    const hasRuling = db.prepare("SELECT 1 FROM librarian_ruling WHERE request = ? LIMIT 1");
    const rows = db.prepare("SELECT key FROM ticket_queue WHERE test = 0 AND filed_at >= ? AND request_ids != '[]' ORDER BY filed_at").all(cut) as { key: string }[];
    let open: QueueTicket[] | undefined;
    let n = 0;
    for (const { key } of rows) {
      const tk = q().get(key);
      if (!tk || tk.test) continue;
      for (const id of tk.requestIds) {
        if (hasRuling.get(id)) {
          firstSeen.delete(id);
          continue;
        }
        const seen = firstSeen.get(id) ?? t;
        firstSeen.set(id, seen);
        if (t - seen < grace) continue;
        open ??= openTickets();
        const earlier = open.find((x) => x.id !== tk.id && x.requestIds.includes(id) && x.filedAt < tk.filedAt);
        const folded = !earlier && tk.also.length > 0 && !requestIdsIn(tk.title, tk.hisWords).includes(id);
        const into = earlier ?? tk;
        const p: IntakePoint = { request: id, words: tk.hisWords || tk.title, at: tk.filedAt, by: "him", repo: tk.repo, code: tk.code, title: tk.title };
        const old = t - Date.parse(tk.filedAt) > OLD_AFTER_MS;
        const objectives = objectivesOf(into.id);
        const v = objectives.length ? o.judge?.(p.words, objectives.filter((x) => !x.startsWith("one-off: "))) : undefined;
        const clash = v?.kind === "back" ? ` · his newest word wins over his older ruling: ${v.why.replace(/^it offers what he ruled out: /, "")}` : "";
        if (clash) q().comment(into.id, { by: "librarian", text: `His newest word wins over his older ruling: ${v!.why.replace(/^it offers what he ruled out: /, "")}.` });
        const why = earlier
          ? `its request is on ${earlier.code} already; ${tk.code} was written into its spine for it too`
          : folded
            ? `a row of it was folded into ${tk.code}, the open ticket of its subject`
            : `${tk.code} was written into its spine for it and the queue filed it`;
        record(p, { kind: earlier || folded ? "joins" : "new", target: into.id, objectives, why: why + clash, old });
        firstSeen.delete(id);
        n++;
      }
    }
    return n;
  }

  /** his answer closes the clarify it answers. */
  function answer(id: number): boolean {
    return db.prepare("UPDATE librarian_ruling SET open = 0 WHERE id = ? AND kind = 'clarify'").run(id).changes > 0;
  }
  function rulings(f: { request?: string; limit?: number } = {}): Ruling[] {
    const rows = (f.request ? db.prepare("SELECT * FROM librarian_ruling WHERE request = ? ORDER BY id").all(f.request) : db.prepare("SELECT * FROM librarian_ruling ORDER BY id DESC LIMIT ?").all(f.limit ?? 50)) as RulingRow[];
    return rows.map(toRuling);
  }
  const openQuestions = (objective?: string): Ruling[] =>
    (db.prepare("SELECT * FROM librarian_ruling WHERE kind = 'clarify' AND open = 1 ORDER BY id").all() as RulingRow[]).map(toRuling).filter((r) => !objective || r.objectives.includes(objective));
  const failures = (): Ruling[] => (db.prepare("SELECT * FROM librarian_ruling WHERE why = 'transcription failed' ORDER BY id").all() as RulingRow[]).map(toRuling);

  return { rule, sweepFiled, topicOf, attach: (tq: TicketQueue) => void (queue = tq), answer, rulings, openQuestions, failures, objectivesOf, evidenceOf };
}
