import type { DB } from "../db.js";
import { homeRepo } from "../identity.js";
import { quotedWords } from "../review/ready.js";

/**
 * E948-S294 (the owner, 7 Dec: "a single ticket for a card exists in the database. And then we keep updating the status
 * of this ticket ... there is some guy that is owning the ticket ... making sure it doesn't disappear" and "FULLY ROBUST,
 * EXTREMELY SIMPLE FLOW ... WE CANT BE REINVENTING THE WHEEL"; 20:35Z: "one single place where the tickets are, not six").
 *
 * A plain job queue: one row per ticket (`<repo>/<code>`), a state, a deadline per state (the visibility timeout), a
 * retry count, and a stuck list (dead letters) after MAX_TRIES missed deadlines. The state is read from the spine on
 * every pass (review/ticketWatch reconciles it), so the spine stays the record (root L-45); this table holds only
 * timing, retries, comments and the one urgency label. Dropped, the next pass rebuilds it from the spines.
 */

export type TicketState = "received" | "working" | "answer_ready" | "in_inbox" | "closed";
export type Urgency = "urgent" | "normal";

/** the owner's numbers: minutes per step. Urgent: 1 + 15 + 4 = 20; normal: 10 + 200 + 30 = 240 (4 h). */
export const STEP_MIN: Record<Urgency, Record<"received" | "working" | "answer_ready", number>> = {
  urgent: { received: 1, working: 15, answer_ready: 4 },
  normal: { received: 10, working: 200, answer_ready: 30 },
};
export const TOTAL_MIN: Record<Urgency, number> = { urgent: 20, normal: 240 };
/** a third missed deadline puts the ticket on the stuck list. */
export const MAX_TRIES = 3;
/** an open urgent ticket this long past its due time with no card counts as lost. */
export const LOST_AFTER_MS = 4 * 60 * 60_000;
const ORDER: TicketState[] = ["received", "working", "answer_ready", "in_inbox", "closed"];
const STEPS = ["received", "working", "answer_ready"] as const;

/** how long the review gate may hold a card: an urgent one at most its answer_ready step, every other card 30 minutes. */
export function holdLimitMs(urgent: boolean): number {
  return (urgent ? STEP_MIN.urgent.answer_ready : 30) * 60_000;
}

/** the one key of a ticket: the repo's checkout name (the code repo answers to both its names) and the row code. */
export function ticketKey(repo: string, code: string): string {
  const n = repo.split("/").pop() ?? repo;
  return `${n === "epic-team" ? homeRepo() : n}/${code}`;
}

export const REQUEST_ID = /\b(?:vn|ch|call)_[0-9a-f]{6,}\b/g;
export const requestIdsIn = (...texts: (string | undefined)[]): string[] => [...new Set(texts.flatMap((t) => (t ?? "").match(REQUEST_ID) ?? []))];

export interface Comment {
  at: string;
  by: string;
  text: string;
}

interface Row {
  key: string;
  repo: string;
  code: string;
  spine: string | null;
  title: string;
  his_words: string;
  urgency: Urgency;
  owner: string;
  state: TicketState;
  state_since: string;
  deadline_at: string | null;
  due_at: string;
  lease_until: string | null;
  attempts: number;
  stale_since: string | null;
  dead_at: string | null;
  woke_at: string | null;
  card_id: string | null;
  card_link: string | null;
  topic: string;
  rounds: number;
  also: string;
  request_ids: string;
  comments: string;
  test: number;
  filed_at: string;
  inbox_at: string | null;
  closed_at: string | null;
  updated_at: string;
}

/** a ticket as the API shows it. */
export interface QueueTicket {
  id: string;
  repo: string;
  code: string;
  spine?: string;
  title: string;
  hisWords: string;
  urgency: Urgency;
  state: TicketState;
  stateSince: string;
  owner: string;
  comments: Comment[];
  updatedAt: string;
  cardId?: string;
  cardLink?: string;
  /** one topic, one ticket: the topic key ('' unknown), the new asks folded in (rounds), their rows' keys (also). */
  topic: string;
  rounds: number;
  also: string[];
  deadlineAt?: string;
  dueAt: string;
  leaseUntil?: string;
  attempts: number;
  staleSince?: string;
  deadAt?: string;
  filedAt: string;
  inboxAt?: string;
  closedAt?: string;
  requestIds: string[];
  test: boolean;
}

export interface QueueEvent {
  at: string;
  from: string | null;
  to: string;
  why: string;
}

export function ensureTicketQueue(db: DB): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ticket_queue (
      key TEXT PRIMARY KEY,
      repo TEXT NOT NULL,
      code TEXT NOT NULL,
      spine TEXT,
      title TEXT NOT NULL DEFAULT '',
      his_words TEXT NOT NULL DEFAULT '',
      urgency TEXT NOT NULL DEFAULT 'normal',
      owner TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL,
      state_since TEXT NOT NULL,
      deadline_at TEXT,
      due_at TEXT NOT NULL,
      lease_until TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      stale_since TEXT,
      dead_at TEXT,
      woke_at TEXT,
      card_id TEXT,
      card_link TEXT,
      topic TEXT NOT NULL DEFAULT '',
      rounds INTEGER NOT NULL DEFAULT 0,
      also TEXT NOT NULL DEFAULT '[]',
      request_ids TEXT NOT NULL DEFAULT '[]',
      comments TEXT NOT NULL DEFAULT '[]',
      test INTEGER NOT NULL DEFAULT 0,
      filed_at TEXT NOT NULL,
      inbox_at TEXT,
      closed_at TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ticket_queue_events (
      key TEXT NOT NULL,
      at TEXT NOT NULL,
      from_state TEXT,
      to_state TEXT NOT NULL,
      why TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS ticket_queue_events_key ON ticket_queue_events (key, at);
  `);
}

const iso = (ms: number) => new Date(ms).toISOString();
const ms = (s: string | null | undefined) => (s ? Date.parse(s) : NaN);
const json = <T>(s: string, d: T): T => {
  try {
    return JSON.parse(s) as T;
  } catch {
    return d;
  }
};

/** minutes from filing up to the end of this step (the step's place on the urgency's clock). */
const upTo = (u: Urgency, s: TicketState) => {
  const i = STEPS.indexOf(s as (typeof STEPS)[number]);
  return i < 0 ? 0 : STEPS.slice(0, i + 1).reduce((n, x) => n + STEP_MIN[u][x], 0);
};
/** a step's deadline: on the filing's clock (finishing early gives the slack to the next step), never before now. */
const deadlineFor = (u: Urgency, s: TicketState, filedAt: string, now: number): string | null =>
  s === "in_inbox" || s === "closed" ? null : iso(Math.max(now, ms(filedAt) + upTo(u, s) * 60_000));
/**
 * a new step's deadline: never less than a minute from now; a ticket the watcher imports (a row filed before the queue
 * knew it) whose step deadline is already past gets a fresh clock for that step (its due time stays honest).
 */
const stepDeadline = (u: Urgency, s: TicketState, filedAt: string, now: number, imported = false): string | null => {
  const d = deadlineFor(u, s, filedAt, now);
  if (!d) return null;
  if (imported && ms(d) <= now) return iso(now + STEP_MIN[u][s as (typeof STEPS)[number]] * 60_000);
  return iso(Math.max(ms(d), now + 60_000));
};

export function toTicket(r: Row): QueueTicket {
  return {
    id: r.key,
    repo: r.repo,
    code: r.code,
    ...(r.spine ? { spine: r.spine } : {}),
    title: r.title,
    hisWords: r.his_words,
    urgency: r.urgency,
    state: r.state,
    stateSince: r.state_since,
    owner: r.owner,
    comments: json<Comment[]>(r.comments, []),
    updatedAt: r.updated_at,
    ...(r.card_id ? { cardId: r.card_id } : {}),
    ...(r.card_link ? { cardLink: r.card_link } : {}),
    topic: r.topic,
    rounds: r.rounds,
    also: json<string[]>(r.also, []),
    ...(r.deadline_at ? { deadlineAt: r.deadline_at } : {}),
    dueAt: r.due_at,
    ...(r.lease_until ? { leaseUntil: r.lease_until } : {}),
    attempts: r.attempts,
    ...(r.stale_since ? { staleSince: r.stale_since } : {}),
    ...(r.dead_at ? { deadAt: r.dead_at } : {}),
    filedAt: r.filed_at,
    ...(r.inbox_at ? { inboxAt: r.inbox_at } : {}),
    ...(r.closed_at ? { closedAt: r.closed_at } : {}),
    requestIds: json<string[]>(r.request_ids, []),
    test: !!r.test,
  };
}

export interface FileInput {
  repo: string;
  code: string;
  spine?: string;
  title: string;
  urgent: boolean;
  words?: string;
  requestIds?: string[];
  test?: boolean;
  filedAt?: string;
  /** the watcher back-fills a row filed before the queue knew it: a past step deadline starts a fresh clock. */
  imported?: boolean;
  /** the topic key (else the queue's topicOf); a new ask on an open ticket's topic folds into that ticket. */
  topic?: string;
}

/** how a request's topic key is made (swappable); '' = unknown, never merged. */
export type TopicOf = (r: { repo: string; code: string; title: string; words?: string }) => string;

export interface Observed {
  state: TicketState;
  owner?: string;
  leaseUntil?: string;
  cardId?: string;
  cardLink?: string;
  title?: string;
  urgent?: boolean;
  requestIds?: string[];
  why?: string;
  /** the first look at a ticket the watcher just imported: a past step deadline starts a fresh clock. */
  imported?: boolean;
}

export interface QueueSummary {
  days: number;
  urgent: number;
  inInbox: number;
  late: number;
  lost: number;
  staleNow: number;
  deadNow: number;
  rows: { id: string; title: string; filedAt: string; state: TicketState; dueAt: string; inboxAt?: string; lost: boolean }[];
}

export type TicketQueue = ReturnType<typeof createTicketQueue>;

export function createTicketQueue(db: DB, o: { now?: () => Date; topicOf?: TopicOf } = {}) {
  ensureTicketQueue(db);
  const now = () => (o.now?.() ?? new Date()).getTime();
  const getRow = (key: string) => db.prepare("SELECT * FROM ticket_queue WHERE key = ?").get(key) as Row | undefined;
  const event = (key: string, from: string | null, to: string, why: string, at: string) =>
    db.prepare("INSERT INTO ticket_queue_events (key, at, from_state, to_state, why) VALUES (?, ?, ?, ?, ?)").run(key, at, from, to, why.slice(0, 300));
  const set = (key: string, f: Partial<Row>) => {
    const cols = Object.keys(f);
    if (!cols.length) return;
    db.prepare(`UPDATE ticket_queue SET ${cols.map((c) => `${c} = @${c}`).join(", ")} WHERE key = @key`).run({ ...f, key });
  };

  /** the ticket a row belongs to: its own, or the open ticket its topic folded it into. */
  function resolve(key: string): string | undefined {
    if (getRow(key)) return key;
    return (db.prepare("SELECT key FROM ticket_queue WHERE instr(also, ?) > 0 ORDER BY state = 'closed', filed_at DESC LIMIT 1").get(JSON.stringify(key)) as { key: string } | undefined)?.key;
  }

  /**
   * the ticket exists the moment the request is queued (idempotent; urgency only ever goes up while it is open).
   * One topic, one ticket, one card (the owner, 7 Dec): a new ask on the topic of an open ticket becomes a new round on it.
   */
  function file(i: FileInput): QueueTicket & { mergedFrom?: string } {
    const own = ticketKey(i.repo, i.code);
    const key = resolve(own) ?? own;
    const t = now();
    const at = iso(t);
    const words = (i.words?.trim() || quotedWords(i.title)).slice(0, 1500);
    const ids = [...new Set([...(i.requestIds ?? []), ...requestIdsIn(i.title, i.words)])];
    const r = getRow(key);
    let topic = "";
    try {
      topic = (i.topic ?? o.topicOf?.({ repo: i.repo, code: i.code, title: i.title, ...(i.words ? { words: i.words } : {}) }) ?? "").trim().slice(0, 200);
    } catch {
      topic = "";
    }
    if (!r && topic && !i.test) {
      const same = db.prepare("SELECT * FROM ticket_queue WHERE topic = ? AND state != 'closed' AND test = 0 AND key != ? ORDER BY filed_at LIMIT 1").get(topic, key) as Row | undefined;
      if (same) {
        const had = json<string[]>(same.request_ids, []);
        set(same.key, {
          ...upgrade(same, !!i.urgent, t),
          rounds: same.rounds + 1,
          also: JSON.stringify([...new Set([...json<string[]>(same.also, []), key])]),
          request_ids: JSON.stringify([...new Set([...had, ...ids])]),
          updated_at: at,
        });
        comment(same.key, { by: "queue", text: `New ask on this topic: ${i.code} ${i.title.slice(0, 160)}${i.words?.trim() ? ` His words: "${i.words.trim()}"` : ""}`, at });
        event(same.key, same.state, same.state, `same topic: ${i.code}`, at);
        return { ...toTicket(getRow(same.key)!), mergedFrom: key };
      }
    }
    if (!r) {
      const u: Urgency = i.urgent ? "urgent" : "normal";
      const filed = i.filedAt && Number.isFinite(ms(i.filedAt)) && ms(i.filedAt) <= t ? iso(ms(i.filedAt)) : at;
      db.prepare(
        `INSERT INTO ticket_queue (key, repo, code, spine, title, his_words, urgency, owner, state, state_since, deadline_at, due_at, attempts, topic, request_ids, comments, test, filed_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, '', 'received', ?, ?, ?, 0, ?, ?, '[]', ?, ?, ?)`,
      ).run(key, key.split("/")[0], i.code, i.spine ?? null, i.title.slice(0, 500), words, u, at, i.imported ? stepDeadline(u, "received", filed, t, true) : deadlineFor(u, "received", filed, t), iso(ms(filed) + TOTAL_MIN[u] * 60_000), topic, JSON.stringify(ids), i.test ? 1 : 0, filed, at);
      event(key, null, "received", i.imported ? "imported" : "filed", at);
      return toTicket(getRow(key)!);
    }
    const f: Partial<Row> = {};
    if (key !== own) {
      // a row already folded into this ticket: only its urgency and request ids count
      const had = json<string[]>(r.request_ids, []);
      const f: Partial<Row> = { ...upgrade(r, !!i.urgent, t), ...(ids.some((x) => !had.includes(x)) ? { request_ids: JSON.stringify([...new Set([...had, ...ids])]) } : {}) };
      if (Object.keys(f).length) set(key, { ...f, updated_at: at });
      return { ...toTicket(getRow(key)!), mergedFrom: own };
    }
    if (!r.spine && i.spine) f.spine = i.spine;
    if (!r.topic && topic) f.topic = topic;
    if (!r.his_words && words) f.his_words = words;
    const had = json<string[]>(r.request_ids, []);
    if (ids.some((x) => !had.includes(x))) f.request_ids = JSON.stringify([...new Set([...had, ...ids])]);
    Object.assign(f, upgrade(r, !!i.urgent, t));
    if (Object.keys(f).length) set(key, { ...f, updated_at: at });
    return toTicket(getRow(key)!);
  }

  /** normal → urgent (never back while open): the urgent clock from filing, the current step's deadline pulled in. */
  function upgrade(r: Row, urgent: boolean, t: number): Partial<Row> {
    if (!urgent || r.urgency === "urgent" || r.state === "closed") return {};
    const f: Partial<Row> = { urgency: "urgent", due_at: iso(ms(r.filed_at) + TOTAL_MIN.urgent * 60_000) };
    const d = deadlineFor("urgent", r.state, r.filed_at, t);
    if (d && r.deadline_at && d < r.deadline_at) f.deadline_at = d;
    return f;
  }

  /** the reconcile step: the state the spine (and the inbox, and the runs) show now. */
  function observe(key0: string, ob: Observed): QueueTicket | undefined {
    const key = resolve(key0) ?? key0;
    const r = getRow(key);
    if (!r) return undefined;
    const t = now();
    const at = iso(t);
    const f: Partial<Row> = {};
    if (ob.owner !== undefined && ob.owner !== r.owner) f.owner = ob.owner;
    if (ob.leaseUntil !== undefined && ob.leaseUntil !== (r.lease_until ?? "")) f.lease_until = ob.leaseUntil || null;
    if (ob.cardId && ob.cardId !== r.card_id) f.card_id = ob.cardId;
    if (ob.cardLink && ob.cardLink !== r.card_link) f.card_link = ob.cardLink;
    if (ob.title && ob.title.slice(0, 500) !== r.title) f.title = ob.title.slice(0, 500);
    const had = json<string[]>(r.request_ids, []);
    if (ob.requestIds?.some((x) => !had.includes(x))) f.request_ids = JSON.stringify([...new Set([...had, ...ob.requestIds])]);
    Object.assign(f, upgrade(r, !!ob.urgent, t));
    const u = (f.urgency ?? r.urgency) as Urgency;
    const from = ORDER.indexOf(r.state);
    const to = ORDER.indexOf(ob.state);
    if (to > from) {
      // forward: a new step, its own deadline; a miss shown before is cleared (tries used stay)
      Object.assign(f, { state: ob.state, state_since: at, deadline_at: stepDeadline(u, ob.state, r.filed_at, t, ob.imported), stale_since: null, dead_at: null, woke_at: null });
      if (ob.state === "in_inbox" && !r.inbox_at) f.inbox_at = at;
      if (ob.state === "closed") f.closed_at = at;
      event(key, r.state, ob.state, ob.why ?? "moved on", at);
    } else if (to < from) {
      // back (sent back, a rework, reopened): a fresh step clock from now, tries reset
      const back = ob.state;
      const d = back === "in_inbox" ? null : iso(t + STEP_MIN[u][back as (typeof STEPS)[number]] * 60_000);
      Object.assign(f, { state: back, state_since: at, deadline_at: d, attempts: 0, stale_since: null, dead_at: null, woke_at: null, closed_at: null });
      event(key, r.state, back, ob.why ?? "went back", at);
    }
    if (Object.keys(f).length) set(key, { ...f, updated_at: at });
    return toTicket(getRow(key)!);
  }

  /** open tickets past their step's deadline and not on the stuck list: urgent first, then the oldest deadline. */
  function due(at: Date = new Date(now())): QueueTicket[] {
    return (
      db
        .prepare(
          `SELECT * FROM ticket_queue WHERE state NOT IN ('closed', 'in_inbox') AND dead_at IS NULL AND deadline_at IS NOT NULL AND deadline_at < ?
           ORDER BY CASE urgency WHEN 'urgent' THEN 0 ELSE 1 END, deadline_at`,
        )
        .all(at.toISOString()) as Row[]
    ).map(toTicket);
  }

  /** a missed deadline: one more try (the deadline renewed), or the stuck list on the third. */
  function retry(key: string, at: Date = new Date(now())): { row: QueueTicket; dead: boolean } | undefined {
    const r = getRow(key);
    if (!r) return undefined;
    const t = at.getTime();
    const attempts = r.attempts + 1;
    const dead = attempts >= MAX_TRIES;
    const step = STEP_MIN[r.urgency][r.state as "received" | "working" | "answer_ready"] ?? 0;
    set(key, { attempts, stale_since: r.stale_since ?? iso(t), ...(dead ? { dead_at: iso(t) } : { deadline_at: iso(t + step * 60_000) }), updated_at: iso(t) });
    event(key, r.state, r.state, dead ? `missed its deadline: try ${attempts} of ${MAX_TRIES}, on the stuck list` : `missed its deadline: try ${attempts} of ${MAX_TRIES}`, iso(t));
    return { row: toTicket(getRow(key)!), dead };
  }

  /** what a worker or a check says about the ticket (comments annotate, never hold). Last 20 kept. */
  function comment(key: string, c: { by: string; text: string; at?: string }): QueueTicket | undefined {
    const r = getRow(key);
    const text = c.text.replace(/\s+/g, " ").trim().slice(0, 300);
    if (!r || !text) return undefined;
    const at = c.at ?? iso(now());
    const list = [...json<Comment[]>(r.comments, []), { at, by: c.by.trim().slice(0, 80) || "someone", text }].slice(-20);
    set(key, { comments: JSON.stringify(list), updated_at: at });
    return toTicket(getRow(key)!);
  }

  function list(f: { open?: boolean; urgent?: boolean; test?: boolean; sinceDays?: number } = {}): QueueTicket[] {
    const where: string[] = [];
    const args: unknown[] = [];
    if (f.open) where.push("state != 'closed'");
    if (f.urgent) where.push("urgency = 'urgent'");
    if (!f.test) where.push("test = 0");
    if (f.sinceDays) {
      where.push("(updated_at >= ? OR state != 'closed')");
      args.push(iso(now() - f.sinceDays * 86_400_000));
    }
    return (db.prepare(`SELECT * FROM ticket_queue ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY CASE urgency WHEN 'urgent' THEN 0 ELSE 1 END, filed_at DESC`).all(...args) as Row[]).map(toTicket);
  }

  const get = (key: string) => {
    const r = getRow(resolve(key) ?? key);
    return r ? toTicket(r) : undefined;
  };
  const events = (key: string): QueueEvent[] =>
    (db.prepare("SELECT at, from_state, to_state, why FROM ticket_queue_events WHERE key = ? ORDER BY at, rowid").all(key) as { at: string; from_state: string | null; to_state: string; why: string }[]).map((e) => ({ at: e.at, from: e.from_state, to: e.to_state, why: e.why }));
  /** every ticket by key (one read for a whole review list). */
  const byKey = (): Map<string, QueueTicket> =>
    new Map((db.prepare("SELECT * FROM ticket_queue WHERE state != 'closed' OR updated_at >= ?").all(iso(now() - 14 * 86_400_000)) as Row[]).map((r) => [r.key, toTicket(r)]));
  /** the event log keeps 14 days; a closed ticket 30 (the summary's window is at most that). */
  const prune = () => {
    db.prepare("DELETE FROM ticket_queue_events WHERE at < ?").run(iso(now() - 14 * 86_400_000));
    db.prepare("DELETE FROM ticket_queue WHERE state = 'closed' AND updated_at < ?").run(iso(now() - 30 * 86_400_000));
  };

  /** the key result "urgent requests lost = 0": the owner's urgent tickets filed in the window, late and lost. */
  function summary(at: Date = new Date(now()), days = 7): QueueSummary {
    const t = at.getTime();
    const rs = db.prepare("SELECT * FROM ticket_queue WHERE urgency = 'urgent' AND test = 0 AND filed_at >= ?").all(iso(t - days * 86_400_000)) as Row[];
    const open = (r: Row) => r.state !== "closed" && r.state !== "in_inbox";
    const lostOf = (r: Row) => !!r.dead_at || (open(r) && !r.card_id && t > ms(r.due_at) + LOST_AFTER_MS);
    const lateOf = (r: Row) => (r.inbox_at ? ms(r.inbox_at) > ms(r.due_at) : open(r) && t > ms(r.due_at));
    const bad = rs.filter((r) => lostOf(r) || lateOf(r));
    return {
      days,
      urgent: rs.length,
      inInbox: rs.filter((r) => !!r.inbox_at).length,
      late: rs.filter(lateOf).length,
      lost: rs.filter(lostOf).length,
      staleNow: rs.filter((r) => open(r) && !!r.stale_since).length,
      deadNow: rs.filter((r) => open(r) && !!r.dead_at).length,
      rows: bad.map((r) => ({ id: r.key, title: r.title, filedAt: r.filed_at, state: r.state, dueAt: r.due_at, ...(r.inbox_at ? { inboxAt: r.inbox_at } : {}), lost: lostOf(r) })),
    };
  }

  /** tickets on the stuck list whose Delivery Manager was not woken yet (never TEST): urgent first, oldest first. */
  const unwoken = (): QueueTicket[] =>
    (db.prepare("SELECT * FROM ticket_queue WHERE dead_at IS NOT NULL AND woke_at IS NULL AND test = 0 AND state NOT IN ('closed', 'in_inbox') ORDER BY CASE urgency WHEN 'urgent' THEN 0 ELSE 1 END, dead_at").all() as Row[]).map(toTicket);
  const markWoke = (key: string) => set(key, { woke_at: iso(now()), updated_at: iso(now()) });

  return { resolve, file, observe, unwoken, markWoke, due, retry, comment, list, get, events, byKey, prune, summary };
}
