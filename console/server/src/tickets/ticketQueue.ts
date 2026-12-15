import type { DB } from "../db.js";
import { homeRepo, ownerName } from "../identity.js";
import { quotedWords } from "../review/ready.js";
import { topicPage, topicWords, urlsIn } from "../inbox/sameTopic.js";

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

/**
 * `snoozed`: he snoozed its card himself (` — snoozed until: <date>` on the row's status). It waits by his choice: no step
 * deadline runs, no retry, no stuck list, never late or lost, until the date passes or his press moves the row; then it
 * comes back to the state its row shows, on a fresh step clock (E948-S294).
 */
export type TicketState = "received" | "working" | "answer_ready" | "snoozed" | "in_inbox" | "closed";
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
const ORDER: TicketState[] = ["received", "working", "answer_ready", "snoozed", "in_inbox", "closed"];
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
  round_at: string | null;
  /** E948-S309: his words that started this round, the round's short name (named from them), the row title it had then. */
  round_words: string | null;
  round_name: string | null;
  round_title: string | null;
  inbox_at: string | null;
  snoozed_until: string | null;
  closed_at: string | null;
  updated_at: string;
  detail: string;
  detail_at: string | null;
  /** why the sweeper put it on the stuck list itself (`<kind>: <text>`), cleared when the ticket moves. */
  stuck_why: string | null;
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
  /**
   * E948-S148 (the owner, 8 Dec 16:01Z: "how long has it been working on? since the latest request like the request that
   * triggered the work not their original request of like version one of the card"): when THIS round started, his newest
   * request on the ticket or its reopen; filedAt for a first round. Asked, due, the step clock and inboxAt run from it.
   */
  roundAt?: string;
  /**
   * E948-S309 (the owner, 8 Dec: his Honor upgrade round showed as "Alternatives to the POCO X8 Pro Max"): this round's
   * name, from his newest request on the ticket. Absent for a first round, before it is named, or once the row's own title
   * was rewritten for the round (the row then names it).
   */
  roundName?: string;
  /** when this round's card reached his inbox. */
  inboxAt?: string;
  /** his snooze on its card ends then (state `snoozed`). */
  snoozedUntil?: string;
  closedAt?: string;
  requestIds: string[];
  test: boolean;
  /** the sweeper's reason it is on the stuck list (`<kind>: <text>`): a card gone without his press, a late start, a request that never reported back. */
  stuckWhy?: string;
  /** when its Delivery Manager was woken for the stuck list. */
  wokeAt?: string;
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
    -- the spine record's card minute per ticket (a git look-up), kept so a restart never asks it again;
    -- a cache of the repo's history, never saved into the repo file
    CREATE TABLE IF NOT EXISTS ticket_card_record (
      key TEXT PRIMARY KEY,
      card_at TEXT,
      asked_at TEXT NOT NULL
    );
  `);
  const cols = (db.prepare("PRAGMA table_info(ticket_queue)").all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes("snoozed_until")) db.exec("ALTER TABLE ticket_queue ADD COLUMN snoozed_until TEXT");
  // E948-S294 iteration 4 (his vn_7ece2820: "in the database you have all the full detail"): the ticket's own ledger row,
  // header name -> cell text, and when it last changed
  if (!cols.includes("detail")) db.exec("ALTER TABLE ticket_queue ADD COLUMN detail TEXT NOT NULL DEFAULT '{}'");
  if (!cols.includes("detail_at")) db.exec("ALTER TABLE ticket_queue ADD COLUMN detail_at TEXT");
  if (!cols.includes("round_at")) db.exec("ALTER TABLE ticket_queue ADD COLUMN round_at TEXT");
  for (const c of ["round_words", "round_name", "round_title", "stuck_why"]) if (!cols.includes(c)) db.exec(`ALTER TABLE ticket_queue ADD COLUMN ${c} TEXT`);
  backfillRounds(db);
  backfillRoundWords(db);
}

/**
 * E948-S148: a ticket kept before rounds were counted (or read back from an older repo file) gets its round from its own
 * events: its last move back from his inbox (or from closed) into work, else its filing; its due time and its inbox
 * minute follow that round. Rows that already have a round are never touched.
 */
export function backfillRounds(db: DB): void {
  const back = `(SELECT MAX(e.at) FROM ticket_queue_events e WHERE e.key = ticket_queue.key AND e.from_state IN ('in_inbox', 'closed') AND e.to_state IN ('received', 'working', 'answer_ready'))`;
  const tx = db.transaction(() => {
    db.exec(`UPDATE ticket_queue SET round_at = COALESCE(${back}, filed_at) WHERE round_at IS NULL`);
    db.exec(
      `UPDATE ticket_queue SET due_at = strftime('%Y-%m-%dT%H:%M:%fZ', round_at, '+' || (CASE urgency WHEN 'urgent' THEN ${TOTAL_MIN.urgent} ELSE ${TOTAL_MIN.normal} END) || ' minutes')
       WHERE round_at > filed_at AND due_at < round_at`,
    );
    db.exec(
      `UPDATE ticket_queue SET inbox_at = (SELECT MAX(e.at) FROM ticket_queue_events e WHERE e.key = ticket_queue.key AND e.to_state = 'in_inbox' AND e.at > ticket_queue.round_at)
       WHERE round_at > filed_at AND (inbox_at IS NULL OR inbox_at < round_at)`,
    );
  });
  tx();
}

/**
 * E948-S309: an open ticket in a later round, kept before rounds were named, gets its round's words from its comments:
 * his, after its card last reached his inbox before the round, up to the round's start. Named on the next naming pass.
 */
export function backfillRoundWords(db: DB): void {
  const rows = db
    .prepare("SELECT key, title, comments, round_at, filed_at FROM ticket_queue WHERE state != 'closed' AND round_at > filed_at AND round_words IS NULL")
    .all() as Pick<Row, "key" | "title" | "comments" | "round_at" | "filed_at">[];
  const upd = db.prepare("UPDATE ticket_queue SET round_words = ?, round_title = ? WHERE key = ?");
  for (const r of rows) {
    const last = (db.prepare("SELECT MAX(at) AS at FROM ticket_queue_events WHERE key = ? AND to_state IN ('in_inbox', 'closed') AND at < ?").get(r.key, r.round_at) as { at: string | null }).at;
    const words = roundWords(json<Comment[]>(r.comments, []), last ?? r.filed_at, ms(r.round_at));
    if (words) upd.run(words, r.title, r.key);
  }
}

/** E948-S309: his words that started a round: every comment of his since its card reached him (`since`) up to `t`, oldest first. */
export function roundWords(comments: Comment[], since: string, t: number): string {
  const lo = ms(since);
  const seen = new Set<string>();
  const his = comments.filter((c) => !TEAM_VOICE.test(c.by.trim()) && ms(c.at) > lo && ms(c.at) <= t).map((c) => c.text.trim());
  return his.filter((x) => x && !seen.has(x) && seen.add(x)).join("\n").slice(0, 3000);
}

/** who speaks for the team on a ticket (never his request): the queue, the review gate, a run. */
const TEAM_VOICE = /^(queue|review gate|card_qc|run_[0-9a-f]+)$/i;
/**
 * E948-S148: when a round that starts now (at `t`, the ticket moved back from his inbox into work) was asked: his newest
 * comment on the ticket since its card reached his inbox (`since`), else the move itself.
 */
export function roundStart(comments: Comment[], since: string, t: number): string {
  const lo = ms(since);
  const his = comments.filter((c) => !TEAM_VOICE.test(c.by.trim()) && ms(c.at) > lo && ms(c.at) <= t).map((c) => ms(c.at));
  return iso(his.length ? Math.max(...his) : t);
}
/** the start of a row's current round (its filing for a first round or a row kept before rounds were counted). */
const roundOf = (r: Pick<Row, "round_at" | "filed_at">) => r.round_at || r.filed_at;

const iso = (ms: number) => new Date(ms).toISOString();
/** an inbox minute this close to the queue's first look was stamped by that look, not watched. */
const RECORD_SAME_TICK_MS = 5_000;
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
  s === "in_inbox" || s === "closed" || s === "snoozed" ? null : iso(Math.max(now, ms(filedAt) + upTo(u, s) * 60_000));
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
    roundAt: roundOf(r),
    ...(r.round_name && r.round_title === r.title ? { roundName: r.round_name } : {}),
    ...(r.inbox_at ? { inboxAt: r.inbox_at } : {}),
    ...(r.snoozed_until ? { snoozedUntil: r.snoozed_until } : {}),
    ...(r.closed_at ? { closedAt: r.closed_at } : {}),
    requestIds: json<string[]>(r.request_ids, []),
    test: !!r.test,
    ...(r.stuck_why ? { stuckWhy: r.stuck_why } : {}),
    ...(r.woke_at ? { wokeAt: r.woke_at } : {}),
  };
}

/**
 * E948-S294 one topic, one open ticket (the owner, 7 Dec 20:54Z: "when a new ticket comes, can the worker say, 'Is this
 * ticket like another one?' ... why not send feedback to the existing worker and maybe extend the ticket that is in
 * progress?"). A SUGGESTER, never an automatic fold: a dry run over the live open tickets folded two different forms
 * (same words) and two asks on one shared screen (same page). It lists the open tickets that may hold the same
 * question; a judge (the desk, reading them) decides, and folds explicitly (fold) or comments there as his words.
 *
 *   follow-up:   the title says "follow-up of <CODE>" naming the ticket's code or one of its folded rows → 0.95
 *   same page:   a page-hub page of its own (host:port/path, never the console's own screens, /sets/, /inbox, /deck,
 *                /api/) or the same `docs/pages/<dir>` or `port <n>`                                       → 0.9
 *   named:       ≥ 2 shared named things (capitalised product or place names: "OnePlus 15", "Milan")   → 0.4 + 0.4·Jaccard
 *   words:       ≥ 3 shared content words with Jaccard ≥ 0.3 (labels, codes, dates, ids, stop words cut) → 0.4 + 0.4·Jaccard
 */
export interface MatchInput {
  repo?: string;
  title: string;
  words?: string;
  link?: string;
}
/** what a candidate shows of its ticket. */
export type CandidateTicket = Pick<QueueTicket, "id" | "repo" | "code" | "title" | "state" | "owner" | "urgency" | "cardLink" | "updatedAt">;
export interface TopicCandidate {
  ticket: CandidateTicket;
  score: number;
  why: string;
}
export const MATCH = { shared: 3, jaccard: 0.3, namedShared: 2, sure: 0.9 } as const;

const ROW_CODE = /\b(?!EPIC-)[A-Z][A-Z0-9]*-[A-Z]{0,2}\d+\b/g;
const FOLLOW_UP = /\bfollow[- ]?up\s+(?:of|to|on)\s+(?:the\s+)?(?:row\s+)?((?!EPIC-)[A-Z][A-Z0-9]*-[A-Z]{0,2}\d+)\b/gi;
const LEAD = /^\s*(?:(?:URGENT|TOP PRIORITY|ASAP|One-off|today|now)\b[\s,:;!.-]*)+/i;
const MONTHS = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const DATES = new RegExp(`\\b\\d{4}-\\d{2}-\\d{2}(?:[T ][\\d:.]+Z?)?\\b|\\b\\d{1,2}:\\d{2}(?::\\d{2})?Z?\\b|\\b\\d{1,2}\\s+(?:${MONTHS})\\b|\\b(?:${MONTHS})\\s+\\d{1,2}\\b`, "gi");
/** words that say how urgent or how asked, never what about (on top of the inbox's own stop words). */
const MORE_STOP = new Set(
  ("urgent today tonight now asap priority top his him her she they them can could would should will need needs want wants actually more less some any none far good enough very just also still again " +
    "follow followup follow-up part request quote side which who whom own did does not are was were has have had get got out into than then there here best other like same see show shows make made give").split(" "),
);
/** a title as a topic: the labels in front, the `Core:` tail, row codes, request ids and dates cut. */
export function topicTitle(title: string): string {
  return title
    .replace(/\bCore:\s.*$/i, " ")
    .replace(REQUEST_ID, " ")
    .replace(/\(\s*(?:request|requests)\b[^)]*\)/gi, " ")
    .replace(FOLLOW_UP, " ")
    .replace(ROW_CODE, " ")
    .replace(DATES, " ")
    .replace(LEAD, "")
    .replace(/\s+/g, " ")
    .trim();
}
/** the content words of a title (lower case, no stop words, a plural `s` dropped). */
export function contentWords(title: string): Set<string> {
  return new Set([...topicWords(topicTitle(title))].filter((w) => !MORE_STOP.has(w)));
}
/** the named things of a title: capitalised product or place names ("OnePlus 15", "Milan", "POCO", "X8"), lower case. */
export function namedThings(title: string): Set<string> {
  // a name: capitalised and not a stop word; a sentence's first word is capitalised anyway, so it counts only when it
  // looks like a name on its own (a digit, all capitals, a capital inside: "X8", "POCO", "OnePlus") or a name follows it
  const strong = (w: string) => /\d/.test(w) || /^[A-Z]{2,}$/.test(w) || /[a-z][A-Z]/.test(w);
  const named = (w: string | undefined) => !!w && /^[A-Z][A-Za-z0-9]+$/.test(w) && !MORE_STOP.has(w.toLowerCase()) && (strong(w) || topicWords(w).size > 0);
  const out = new Set<string>();
  for (const sentence of topicTitle(title).split(/[.:;!?]\s|[()]/)) {
    const toks = sentence.split(/[^A-Za-z0-9]+/).filter(Boolean);
    for (let i = 0; i < toks.length; i++) {
      const w = toks[i];
      if (!named(w)) continue;
      if (i === 0 && !strong(w) && !named(toks[1])) continue;
      out.add(`${w.toLowerCase()}${toks[i + 1] && /^\d+$/.test(toks[i + 1]) ? ` ${toks[i + 1]}` : ""}`);
    }
  }
  return out;
}
/** the console's own screens and shared pages: never a topic (many tickets link them). */
const SHARED_PATH = /^\/(?:sets|inbox|deck|api|review)(?:\/|$)/i;
const CONSOLE_HOST = /^(?:127\.0\.0\.1|localhost):18750$/i;
/** a page-hub page of its own (host:port/path), or undefined. */
function realPage(url: string | undefined): string | undefined {
  try {
    const u = new URL(url ?? "");
    if (CONSOLE_HOST.test(u.host) || SHARED_PATH.test(u.pathname)) return undefined;
    return topicPage(url);
  } catch {
    return undefined;
  }
}
/** the pages a text points at: page-hub pages, `docs/pages/<dir>`, `port <n>`. */
function pagesIn(...texts: (string | undefined)[]): Set<string> {
  const out = new Set<string>();
  for (const t of texts) {
    if (!t) continue;
    for (const u of urlsIn(t)) {
      const p = realPage(u);
      if (p) out.add(p);
    }
    for (const m of t.matchAll(/\bdocs\/pages\/([A-Za-z0-9._-]+)/g)) out.add(`docs/pages/${m[1]}`);
    for (const m of t.matchAll(/\bport\s+(\d{4,5})\b/gi)) if (m[1] !== "18750") out.add(`port ${m[1]}`);
  }
  return out;
}
const jaccard = (a: Set<string>, b: Set<string>) => {
  const shared = [...a].filter((w) => b.has(w));
  const union = new Set([...a, ...b]).size;
  return { shared, j: union ? shared.length / union : 0 };
};
const round2 = (n: number) => Math.round(n * 100) / 100;
/** why a ticket may hold the same question (score 0..1), or undefined. The ticket side reads its title, his words and its card link. */
export function sameTopicOf(i: MatchInput, t: Pick<QueueTicket, "code" | "title" | "hisWords" | "cardLink" | "also">): { score: number; why: string } | undefined {
  const names = new Set([t.code.toUpperCase(), ...t.also.map((k) => (k.split("/").pop() ?? k).toUpperCase())]);
  for (const m of `${i.title} ${i.words ?? ""}`.matchAll(FOLLOW_UP)) if (names.has(m[1].toUpperCase())) return { score: 0.95, why: `follow-up of ${m[1].toUpperCase()}` };
  const theirs = pagesIn(t.title, t.hisWords, t.cardLink);
  const page = [...pagesIn(i.title, i.words, i.link)].find((p) => theirs.has(p));
  if (page) return { score: 0.9, why: `same page ${page}` };
  let best: { score: number; why: string } | undefined;
  for (const a of [i.title, i.words].filter((x): x is string => !!x?.trim()))
    for (const b of [t.title, t.hisWords].filter((x) => !!x?.trim())) {
      const { shared, j } = jaccard(contentWords(a), contentWords(b));
      const named = [...namedThings(a)].filter((x) => namedThings(b).has(x));
      const score = round2(0.4 + 0.4 * j);
      const hit =
        named.length >= MATCH.namedShared ? { score, why: `same named things: ${named.join(", ")}` } : shared.length >= MATCH.shared && j >= MATCH.jaccard ? { score, why: `same words: ${shared.join(" ")}` } : undefined;
      if (hit && (!best || hit.score > best.score)) best = hit;
    }
  return best;
}
/** the open tickets (never TEST, never closed) that may hold the same question: the best first, then the oldest. */
export function candidates(i: MatchInput, open: QueueTicket[], max = 5, not?: string): TopicCandidate[] {
  const out: (TopicCandidate & { filedAt: string })[] = [];
  for (const t of open) {
    if (t.state === "closed" || t.test || t.id === not) continue;
    const m = sameTopicOf(i, t);
    if (!m) continue;
    out.push({ ticket: { id: t.id, repo: t.repo, code: t.code, title: t.title, state: t.state, owner: t.owner, urgency: t.urgency, ...(t.cardLink ? { cardLink: t.cardLink } : {}), updatedAt: t.updatedAt }, ...m, filedAt: t.filedAt });
  }
  return out
    .sort((a, b) => b.score - a.score || a.filedAt.localeCompare(b.filedAt))
    .slice(0, max)
    .map(({ filedAt: _f, ...c }) => c);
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
  /** the row's `Req: R<n>` when its title no longer shows it (the ticket index cuts titles at "Core:"). */
  req?: string;
}

/** how a request's topic key is made (swappable); '' = unknown, never merged. */
export type TopicOf = (r: { repo: string; code: string; title: string; words?: string; req?: string }) => string;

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
  /** with state `snoozed`: the date or minute his snooze ends. */
  snoozedUntil?: string;
  /** the step must end by then (a held card's hold limit): its deadline is pulled in to it, never pushed out. */
  dueBy?: string;
  /**
   * when its card first reached his inbox by the spine record (the row's first stay in review of 5 minutes or
   * more), for a ticket whose card arrived before the queue first looked at it. The queue was switched on at 21:01Z on
   * 7 Dec and stamped every card already in his inbox with that minute, and a ticket already closed with none, so the key
   * result read 2 of 24. Taken only when it is earlier than that first look (`needsRecord`); a card the queue watched
   * arrive keeps the minute it saw.
   */
  cardAt?: string;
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
  /** pairs of different open tickets (never TEST) that very likely hold one question (score ≥ 0.9), oldest first in each, at most 20: informational. */
  possibleSameTopic: [string, string][];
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

  /** the open tickets the suggester reads (never TEST). */
  const openTickets = (): QueueTicket[] => (db.prepare("SELECT * FROM ticket_queue WHERE state != 'closed' AND test = 0 ORDER BY filed_at").all() as Row[]).map(toTicket);
  /** the open tickets that may hold this question (GET /api/tickets/queue/match, scripts/ticket_queue.py match). */
  const match = (i: MatchInput, max = 5): TopicCandidate[] => candidates(i, openTickets(), max);
  /** pairs of different open tickets that very likely hold one question (a follow-up link, a page of its own): informational. */
  function possibleSameTopic(limit = 20): [string, string][] {
    const open = openTickets();
    const out: [string, string][] = [];
    for (let a = 0; a < open.length && out.length < limit; a++)
      for (let b = a + 1; b < open.length && out.length < limit; b++) {
        const t = open[b];
        const m = sameTopicOf({ title: t.title, ...(t.hisWords ? { words: t.hisWords } : {}), ...(t.cardLink ? { link: t.cardLink } : {}) }, open[a]);
        if (m && m.score >= MATCH.sure) out.push([open[a].id, t.id]);
      }
    return out;
  }
  /**
   * a judge's explicit merge: the ticket folds into the other (its rows become the other's aliases, a new round, urgency
   * up); its own row stays, closed, and every read of its key resolves to the other. Never automatic.
   */
  function fold(key0: string, into0: string, by: string): { ok: true; ticket: QueueTicket } | { ok: false; status: 400 | 404; message: string } {
    const from = getRow(resolve(key0) ?? key0);
    const into = getRow(resolve(into0) ?? into0);
    if (!from || !into) return { ok: false, status: 404, message: `no ticket ${!from ? key0 : into0}` };
    if (from.key === into.key) return { ok: false, status: 400, message: `${key0} is already ticket ${into.key}` };
    if (from.test || into.test) return { ok: false, status: 400, message: "TEST tickets never fold" };
    const at = iso(now());
    set(into.key, {
      ...upgrade(into, from.urgency === "urgent", now()),
      rounds: into.rounds + 1 + from.rounds,
      also: JSON.stringify([...new Set([...json<string[]>(into.also, []), from.key, ...json<string[]>(from.also, [])])]),
      request_ids: JSON.stringify([...new Set([...json<string[]>(into.request_ids, []), ...json<string[]>(from.request_ids, [])])]),
      updated_at: at,
    });
    comment(into.key, { by: "queue", text: `New ask on this topic: ${from.code} ${from.title.slice(0, 160)}${from.his_words ? ` His words: "${from.his_words}"` : ""} (folded by ${by || "someone"})`, at });
    event(into.key, into.state, into.state, `same topic: ${from.code} folded in by ${by || "someone"}`, at);
    if (from.state !== "closed") set(from.key, { state: "closed", state_since: at, closed_at: at, deadline_at: null, updated_at: at });
    event(from.key, from.state, "closed", `folded into ${into.key} by ${by || "someone"}`, at);
    return { ok: true, ticket: toTicket(getRow(into.key)!) };
  }

  /**
   * a row its topic folded into this ticket by mistake (it names a requirement of its own): out of the ticket's
   * rows again, so the next pass files it on its own topic. Only a topic join: a judge's fold keeps the row's own closed
   * ticket, and that stays folded.
   */
  function split(key0: string, member: string, why: string): boolean {
    const r = getRow(resolve(key0) ?? key0);
    if (!r || getRow(member)) return false;
    const also = json<string[]>(r.also, []);
    if (!also.includes(member)) return false;
    const at = iso(now());
    set(r.key, { also: JSON.stringify(also.filter((x) => x !== member)), updated_at: at });
    comment(r.key, { by: "queue", text: `Split off ${member.split("/").pop()}: ${why}`, at });
    event(r.key, r.state, r.state, `split off ${member}: ${why}`.slice(0, 300), at);
    return true;
  }

  /** this row was split off that ticket once: a topic join never takes it back. */
  function splitOff(ticket: string, member: string): boolean {
    return !!db.prepare("SELECT 1 FROM ticket_queue_events WHERE key = ? AND why LIKE ? LIMIT 1").get(ticket, `split off ${member}:%`);
  }

  /** the ticket a row belongs to: its own, or the open ticket its topic folded it into. */
  function resolve(key: string): string | undefined {
    // a row folded into another ticket (by its topic, or by a judge's fold that kept its own closed row) reads as that ticket
    const into = (db.prepare("SELECT key FROM ticket_queue WHERE instr(also, ?) > 0 AND key != ? ORDER BY state = 'closed', filed_at DESC LIMIT 1").get(JSON.stringify(key), key) as { key: string } | undefined)?.key;
    return into ?? (getRow(key) ? key : undefined);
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
      topic = (i.topic ?? o.topicOf?.({ repo: i.repo, code: i.code, title: i.title, ...(i.words ? { words: i.words } : {}), ...(i.req ? { req: i.req } : {}) }) ?? "").trim().slice(0, 200);
    } catch {
      topic = "";
    }
    if (!r && topic && !i.test) {
      // one topic, one open ticket: only an explicit topic key folds by itself (the suggester only suggests, fold() is a judge's)
      const same = db.prepare("SELECT * FROM ticket_queue WHERE topic = ? AND state != 'closed' AND test = 0 AND key != ? ORDER BY filed_at LIMIT 1").get(topic, key) as Row | undefined;
      // a row split off that ticket never folds straight back into it on its topic: it files on its own, with no topic
      if (same && splitOff(same.key, key)) topic = "";
      else if (same) {
        const had = json<string[]>(same.request_ids, []);
        set(same.key, {
          ...upgrade(same, !!i.urgent, t),
          rounds: same.rounds + 1,
          also: JSON.stringify([...new Set([...json<string[]>(same.also, []), key])]),
          request_ids: JSON.stringify([...new Set([...had, ...ids])]),
          // blueprint step 5 (F50): every join names the round from the newest words, never the first round's title
          ...(i.words?.trim() ? { round_words: i.words.trim().slice(0, 1500), round_name: null, round_title: same.title } : {}),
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
        `INSERT INTO ticket_queue (key, repo, code, spine, title, his_words, urgency, owner, state, state_since, deadline_at, due_at, attempts, topic, request_ids, comments, test, filed_at, round_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, '', 'received', ?, ?, ?, 0, ?, ?, '[]', ?, ?, ?, ?)`,
      ).run(key, key.split("/")[0], i.code, i.spine ?? null, i.title.slice(0, 500), words, u, at, i.imported ? stepDeadline(u, "received", filed, t, true) : deadlineFor(u, "received", filed, t), iso(ms(filed) + TOTAL_MIN[u] * 60_000), topic, JSON.stringify(ids), i.test ? 1 : 0, filed, filed, at);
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

  /** normal → urgent (never back while open): the urgent clock from this round's start, the current step's deadline pulled in. */
  function upgrade(r: Row, urgent: boolean, t: number): Partial<Row> {
    if (!urgent || r.urgency === "urgent" || r.state === "closed") return {};
    const f: Partial<Row> = { urgency: "urgent", due_at: iso(ms(roundOf(r)) + TOTAL_MIN.urgent * 60_000) };
    const d = deadlineFor("urgent", r.state, roundOf(r), t);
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
    if (ob.state === "snoozed") {
      // his snooze: waiting by his choice, no clock, any miss and the stuck list cleared
      const until = ob.snoozedUntil ?? null;
      if (r.state !== "snoozed" || until !== r.snoozed_until) {
        Object.assign(f, { state: "snoozed", snoozed_until: until, deadline_at: null, attempts: 0, stale_since: null, dead_at: null, woke_at: null, stuck_why: null });
        if (r.state !== "snoozed") f.state_since = at;
        event(key, r.state, "snoozed", ob.why ?? `snoozed by him until ${until ?? "?"}`, at);
      }
    } else if (r.state === "snoozed") {
      // the snooze ended (its date, or his press): the state its row shows now, on a fresh step clock
      const back = ob.state;
      const d = back === "in_inbox" || back === "closed" ? null : iso(t + STEP_MIN[u][back as (typeof STEPS)[number]] * 60_000);
      Object.assign(f, { state: back, state_since: at, snoozed_until: null, deadline_at: d, attempts: 0, stale_since: null, dead_at: null, woke_at: null, stuck_why: null });
      if (back === "in_inbox" && !r.inbox_at) f.inbox_at = at;
      if (back === "closed") f.closed_at = at;
      event(key, "snoozed", back, ob.why ?? "snooze ended", at);
    } else if (to > from) {
      // forward: a new step, its own deadline; a miss shown before is cleared (tries used stay)
      Object.assign(f, { state: ob.state, state_since: at, deadline_at: stepDeadline(u, ob.state, roundOf(r), t, ob.imported), stale_since: null, dead_at: null, woke_at: null, stuck_why: null });
      // E948-S148: this round's card: its inbox minute is this arrival, not the first round's
      if (ob.state === "in_inbox" && (!r.inbox_at || r.inbox_at < roundOf(r))) f.inbox_at = at;
      if (ob.state === "closed") f.closed_at = at;
      event(key, r.state, ob.state, ob.why ?? "moved on", at);
    } else if (to < from) {
      // back (sent back, a rework, reopened): a fresh step clock from now, tries reset
      const back = ob.state;
      const d = back === "in_inbox" ? null : iso(t + STEP_MIN[u][back as (typeof STEPS)[number]] * 60_000);
      Object.assign(f, { state: back, state_since: at, deadline_at: d, attempts: 0, stale_since: null, dead_at: null, woke_at: null, stuck_why: null, closed_at: null });
      // R2b: a card seen in his inbox after the ticket read as closed (the queue's first look) is its inbox minute too
      if (back === "in_inbox" && (!r.inbox_at || r.inbox_at < roundOf(r))) f.inbox_at = at;
      // E948-S148: back into work from his inbox (or from closed) is a new round, asked by his newest word on it: asked, due
      // and the step clocks run from it (a card the gate sent back before it reached him stays in its round)
      // E948-S315: a card that only left his inbox for its check (answer_ready) with no word of his since is not a new round:
      // it wiped the words of the round he asked
      const asked = back !== "answer_ready" || roundStart(json<Comment[]>(r.comments, []), r.state_since, t) !== iso(t);
      if ((r.state === "in_inbox" || r.state === "closed") && back !== "in_inbox" && asked) {
        const start = roundStart(json<Comment[]>(r.comments, []), r.state_since, t);
        Object.assign(f, { round_at: start, due_at: iso(ms(start) + TOTAL_MIN[u] * 60_000) });
        // E948-S309: the round is named by his words that started it (the naming pass), until the row is retitled for it
        const words = roundWords(json<Comment[]>(r.comments, []), r.state_since, t);
        Object.assign(f, { round_words: words || null, round_name: null, round_title: words ? (f.title ?? r.title) : null });
        // the step's deadline: its fresh clock, or sooner when the round's own clock (from his request) ends first
        const step = deadlineFor(u, back, start, t);
        if (step && d) f.deadline_at = iso(Math.max(Math.min(ms(step), ms(d)), t + 60_000));
      }
      event(key, r.state, back, ob.why ?? "went back", at);
    }
    // a step that must end sooner than its clock (a held card's hold limit): its deadline pulled in, never pushed out
    const step = (f.state ?? r.state) as TicketState;
    const dl = f.deadline_at !== undefined ? f.deadline_at : r.deadline_at;
    if (ob.dueBy && step !== "in_inbox" && step !== "closed" && step !== "snoozed" && !(f.dead_at ?? r.dead_at) && (!dl || ob.dueBy < dl)) f.deadline_at = iso(Math.max(ms(ob.dueBy), t));
    const rec = ob.cardAt ? recordFits(r, ob.cardAt) : undefined;
    if (rec && rec !== (f.inbox_at ?? r.inbox_at)) {
      f.inbox_at = rec;
      event(key, r.state, (f.state ?? r.state) as TicketState, `its card reached his inbox ${rec.slice(0, 16)}Z, before the queue first looked (the spine record)`, at);
    }
    if (Object.keys(f).length) set(key, { ...f, updated_at: at });
    return toTicket(getRow(key)!);
  }

  /** when the queue first looked at the ticket: its last `imported` event (filing and first look are one tick). */
  function firstLook(key: string): string | undefined {
    return (db.prepare("SELECT MAX(at) AS at FROM ticket_queue_events WHERE key = ? AND why = 'imported'").get(key) as { at: string | null } | undefined)?.at ?? undefined;
  }
  /** the queue did not watch its card arrive: imported, and no inbox minute of its own after that first look. */
  function needsRecord(key0: string): boolean {
    const key = resolve(key0) ?? key0;
    const r = getRow(key);
    const look = firstLook(key);
    if (!r || !look) return false;
    return !r.inbox_at || Math.abs(ms(r.inbox_at) - ms(look)) < RECORD_SAME_TICK_MS;
  }
  /** the record's kept answer for a ticket (its card minute, or none) and when it was asked. */
  function recordAnswer(key: string): { at?: string; askedAt: string } | undefined {
    const r = db.prepare("SELECT card_at, asked_at FROM ticket_card_record WHERE key = ?").get(key) as { card_at: string | null; asked_at: string } | undefined;
    return r ? { ...(r.card_at ? { at: r.card_at } : {}), askedAt: r.asked_at } : undefined;
  }
  function saveRecordAnswer(key: string, at: string | undefined, askedAt: string): void {
    db.prepare("INSERT INTO ticket_card_record (key, card_at, asked_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET card_at = excluded.card_at, asked_at = excluded.asked_at").run(key, at ?? null, askedAt);
  }
  /** the record's minute when it may stand for the ticket's card: valid, after filing, before the queue's first look. */
  function recordFits(r: Row, cardAt: string): string | undefined {
    const c = ms(cardAt);
    const look = firstLook(r.key);
    if (!Number.isFinite(c) || !look || !needsRecord(r.key)) return undefined;
    if (c >= ms(look) || c < ms(r.filed_at) - 60_000) return undefined;
    return iso(c);
  }

  /** open tickets past their step's deadline and not on the stuck list: urgent first, then the oldest deadline. */
  function due(at: Date = new Date(now())): QueueTicket[] {
    return (
      db
        .prepare(
          `SELECT * FROM ticket_queue WHERE state NOT IN ('closed', 'in_inbox', 'snoozed') AND dead_at IS NULL AND deadline_at IS NOT NULL AND deadline_at < ?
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
    // E948-S315: his own words are kept whole enough to name a round (his relaunch note's ask sat past 300 characters)
    const text = c.text.replace(/\s+/g, " ").trim().slice(0, c.by.trim() === ownerName() ? 1500 : 300);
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
    const open = (r: Row) => r.state !== "closed" && r.state !== "in_inbox" && r.state !== "snoozed";
    const lostOf = (r: Row) => !!r.dead_at || (open(r) && !r.card_id && t > ms(r.due_at) + LOST_AFTER_MS);
    const lateOf = (r: Row) => (r.inbox_at ? ms(r.inbox_at) > ms(r.due_at) : open(r) && t > ms(r.due_at));
    const bad = rs.filter((r) => lostOf(r) || lateOf(r));
    const pairs = possibleSameTopic(20);
    return {
      days,
      urgent: rs.length,
      inInbox: rs.filter((r) => !!r.inbox_at).length,
      late: rs.filter(lateOf).length,
      lost: rs.filter(lostOf).length,
      staleNow: rs.filter((r) => open(r) && !!r.stale_since).length,
      deadNow: rs.filter((r) => open(r) && !!r.dead_at).length,
      rows: bad.map((r) => ({ id: r.key, title: r.title, filedAt: r.filed_at, state: r.state, dueAt: r.due_at, ...(r.inbox_at ? { inboxAt: r.inbox_at } : {}), lost: lostOf(r) })),
      possibleSameTopic: pairs,
    };
  }

  /** tickets on the stuck list whose Delivery Manager was not woken yet (never TEST): urgent first, oldest first. */
  const unwoken = (): QueueTicket[] =>
    (db.prepare("SELECT * FROM ticket_queue WHERE dead_at IS NOT NULL AND woke_at IS NULL AND test = 0 AND (state NOT IN ('closed', 'in_inbox', 'snoozed') OR (state = 'closed' AND stuck_why IS NOT NULL)) ORDER BY CASE urgency WHEN 'urgent' THEN 0 ELSE 1 END, dead_at").all() as Row[]).map(toTicket);
  /**
   * the sweeper's own catch (blueprint step 2): the ticket goes on the stuck list at once with its reason, so its
   * Delivery Manager is woken once for it. One catch of a kind a round: the same kind again changes nothing until the
   * ticket moves (a move clears it). Returns whether it was put on the list now.
   */
  function chase(key0: string, kind: string, text: string, at: Date = new Date(now())): boolean {
    const key = resolve(key0) ?? key0;
    const r = getRow(key);
    if (!r || r.test) return false;
    if (r.dead_at && (r.stuck_why ?? "").startsWith(`${kind}:`)) return false;
    const why = `${kind}: ${text.replace(/\s+/g, " ").trim()}`.slice(0, 300);
    const t = at.getTime();
    set(key, { dead_at: iso(t), woke_at: null, stuck_why: why, stale_since: r.stale_since ?? iso(t), updated_at: iso(t) });
    event(key, r.state, r.state, `the sweeper: ${why}`, iso(t));
    return true;
  }
  const markWoke = (key: string) => set(key, { woke_at: iso(now()), updated_at: iso(now()) });

  /**
   * the ticket's own ledger row in full (header -> cell), written only when it changed (a row is written only when
   * something moved). Its own clock, detail_at: updated_at stays the queue's (lists, prune). true when it was written.
   */
  function setDetail(key: string, cells: Record<string, string>): boolean {
    const r = db.prepare("SELECT detail FROM ticket_queue WHERE key = ?").get(key) as { detail: string } | undefined;
    if (!r) return false;
    const next = JSON.stringify(cells);
    if (next === r.detail) return false;
    db.prepare("UPDATE ticket_queue SET detail = ?, detail_at = ? WHERE key = ?").run(next, iso(now()), key);
    return true;
  }
  /** the full detail of one ticket (GET /api/tickets/queue/:repo/:code; never on the list). */
  function detailOf(key0: string): { detail: Record<string, string>; detailAt?: string } | undefined {
    const r = db.prepare("SELECT detail, detail_at FROM ticket_queue WHERE key = ?").get(resolve(key0) ?? key0) as { detail: string; detail_at: string | null } | undefined;
    return r ? { detail: json<Record<string, string>>(r.detail, {}), ...(r.detail_at ? { detailAt: r.detail_at } : {}) } : undefined;
  }
  /**
   * the cheap signals the watcher reads on a quiet minute (one statement, the open tickets only): how many open tickets
   * have a deadline, snooze end or lease end in (since, now], and how many open urgent tickets are in a step with a clock.
   */
  function quiet(since: string, at: string): { timers: number; urgent: number } {
    const r = db
      .prepare(
        `SELECT
           SUM(CASE WHEN (deadline_at > @since AND deadline_at <= @at) OR (snoozed_until > @since AND snoozed_until <= @at) OR (lease_until > @since AND lease_until <= @at) THEN 1 ELSE 0 END) AS timers,
           SUM(CASE WHEN urgency = 'urgent' AND state IN ('received', 'working', 'answer_ready') THEN 1 ELSE 0 END) AS urgent
         FROM ticket_queue WHERE state != 'closed'`,
      )
      .get({ since, at }) as { timers: number | null; urgent: number | null };
    return { timers: r.timers ?? 0, urgent: r.urgent ?? 0 };
  }

  /** E948-S309: open tickets whose round has his words and no name yet (the row not retitled since), for the naming pass. */
  function unnamedRounds(limit = 10): { key: string; title: string; words: string }[] {
    return (
      db
        .prepare("SELECT key, title, round_words FROM ticket_queue WHERE state != 'closed' AND round_words IS NOT NULL AND round_name IS NULL AND round_title = title ORDER BY round_at DESC LIMIT ?")
        .all(limit) as { key: string; title: string; round_words: string }[]
    ).map((r) => ({ key: r.key, title: r.title, words: r.round_words }));
  }
  /** E948-S309: the naming pass's name for a ticket's round (only while the row's title is still the one the round started on). */
  function setRoundName(key: string, name: string): boolean {
    const n = name.replace(/\s+/g, " ").trim().slice(0, 110);
    if (!n) return false;
    return db.prepare("UPDATE ticket_queue SET round_name = ?, updated_at = ? WHERE key = ? AND round_title = title AND round_name IS NULL").run(n, iso(now()), key).changes > 0;
  }

  return { unnamedRounds, setRoundName, resolve, file, match, fold, split, possibleSameTopic, observe, needsRecord, recordAnswer, saveRecordAnswer, unwoken, markWoke, chase, due, retry, comment, list, get, events, byKey, prune, summary, setDetail, detailOf, quiet };
}
