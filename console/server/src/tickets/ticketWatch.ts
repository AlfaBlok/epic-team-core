import type { DB } from "../db.js";
import { isTestRow } from "../review/queueNow.js";
import { snoozedNow } from "../inbox/asks.js";
import { rowLabelledUrgent } from "../review/ready.js";
import { snoozeOfCell } from "../review/rows.js";
import { stageOfTicket } from "../review/urgentInWork.js";
import { ownerName } from "../identity.js";
import type { Ticket } from "./ticketIndex.js";
import { holdLimitMs, MAX_TRIES, requestIdsIn, roundWords, ticketKey, type QueueTicket, type TicketQueue, type TicketState } from "./ticketQueue.js";
import { WORKER_ROLE, type WorkLog } from "./workLog.js";

const ORDER: TicketState[] = ["received", "working", "answer_ready", "snoozed", "in_inbox", "closed"];

/**
 * E948-S294: the one owner of every ticket (the owner, 7 Dec: "there is some guy that is owning the ticket ... making sure
 * it doesn't disappear"). Each tick:
 *  a. reconcile: every ticket carrying his request is filed, and moved to the state its spine row, his inbox and the
 *     worker runs show now (the spine is the record; this only reads it);
 *  b. every ticket past its step's deadline gets one more try (queue a worker again, refresh a stale checkout); the third
 *     miss puts it on the stuck list and wakes its Delivery Manager once, asking it to write the stall on the row.
 *  c. the sweep (the blueprint's build step 2, "From your words to a card"): every card waiting on him and every request
 *     of his, not only the hand-offs. A card gone from his inbox without his press is brought back (its checkout
 *     refreshed at once, its manager woken if it stays gone); a request that lands on a closed row reopens it; a card
 *     the card check holds gets an owner and a due time and its worker again past it; an urgent request with no worker
 *     by its due time is caught; a row carrying his request that closes with no card and no press of his is chased;
 *     a retry is briefed only with his words still open, never a request whose card already reached him.
 * The watcher never writes a spine itself (a reopen goes through `reopen`, the console's own writer). One bad ticket
 * never stops the pass.
 */

/** what the inbox shows of a row's card now. */
export interface CardSeen {
  id: string;
  link?: string;
  /** the card is in his inbox (a card, or a held card that reached him anyway). */
  inInbox: boolean;
  /** the card's face says urgent (its `label: urgent`, his urgent words, his top priority). */
  urgent?: boolean;
  /** a held card that reached him past its hold: what the gate found (noted on the ticket once). */
  landed?: string;
  /** the card check holds the card now (not in his inbox): what it found. */
  held?: string;
}

/** what the sweep caught in one pass. */
export interface SweepCount {
  /** cards that left his inbox without his press. */
  cardsLeft: number;
  /** closed rows a new request of his landed on, sent to be reopened. */
  reopened: number;
  /** held cards given an owner and a due time this pass. */
  held: number;
  /** urgent requests with no worker by their due time. */
  lateStarts: number;
  /** rows carrying his request closed with no card and no press of his. */
  unreported: number;
  /** blueprint step 4: worker runs that ended without their work log row (a failed row written for each). */
  noLog?: number;
  /** rows naming a requirement of their own split off a ticket their request alone had folded them into. */
  split?: number;
  /** blueprint step 5: requests of his on imported rows that got the Librarian's ruling this pass. */
  ruled?: number;
}

export interface TicketWatchDeps {
  queue: TicketQueue;
  /** the ticket index's tickets (every state: a closed one closes its ticket). */
  tickets: () => Ticket[];
  /** the cards his inbox (and the TEST list) shows now, by ticketKey. */
  cards: () => Promise<Map<string, CardSeen>>;
  /** the newest worker run for the row: alive while it has not ended; when it started and ended. */
  runOf: (repo: string, code: string) => { id: string; alive: boolean; started?: string; ended?: string } | undefined;
  /** queue one worker for the ticket (queueNow, why "relaunched"; it answers a run already queued). */
  queueRow: (t: QueueTicket) => Promise<unknown>;
  /** pull the ticket's checkout and refresh the ticket index for it, so a card behind a stale checkout appears. */
  refresh: (t: QueueTicket) => Promise<unknown>;
  /** wake the row's Delivery Manager once (idempotency key). */
  wake: (t: QueueTicket, text: string, key: string) => Promise<unknown>;
  /**
   * reopen a closed row a new request of his landed on (the console's spine writer; false when it would not, e.g. a row
   * folded into another: then the ticket is chased instead). Absent: the ticket is chased.
   */
  reopen?: (t: QueueTicket, why: string) => Promise<boolean | unknown>;
  now?: () => Date;
  /** the rows this console files as tickets (its home world's: only its inbox is read); every row when absent. A ticket
   * already in the queue (a request of his filed on another world's row) is followed whatever its world. */
  inScope?: (t: Ticket) => boolean;
  /** reconcile tickets made or moved this many days back (3). */
  days?: number;
  /**
   * E948-S294 iteration 4 (his vn_7ece2820: "in the database you have all the full detail"): the ticket's own ledger row,
   * header -> cell (the ticket index's line for its row); written on the ticket only when it changed.
   */
  detailOf?: (t: Ticket) => Record<string, string> | undefined;
  /**
   * the quiet-minute skip (his vn_a58b7ba9: "Every minute seems super heavy"): with these, a tick reads only cheap
   * signals and does the full pass only when one says something may have moved (see `whyFull`). Absent: every tick is full.
   */
  quiet?: {
    /** the ticket index's version (ticketIndex().version()). */
    indexVersion: () => string;
    /** a mark that changes when a worker run starts or ends (one small query on the runs). */
    runsMark: () => string;
    /** the open tickets' clocks: timers passed in (since, now], open urgent tickets in a clocked step (default: the queue's). */
    clocks?: (since: string, now: string) => { timers: number; urgent: number };
    /** a full pass at least this often (5 min). */
    fullEveryMs?: number;
  };
  /**
   * when the row's card first reached his inbox by the spine record (review/inboxSince firstReviewStay), asked
   * only for a ticket whose card arrived before the queue first looked (`queue.needsRecord`), at most once per
   * RECORD_RETRY_MS a ticket. Never awaited inside a pass: asked one ticket at a time behind the passes, and
   * each answer kept in the console's database (`queue.saveRecordAnswer`), so a restart asks nothing it already knows.
   */
  cardAtOf?: (t: Ticket) => Promise<string | undefined>;
  /**
   * the blueprint's build step 4, the work log (tickets/workLog.ts, one record of a finish): every worker run
   * that ended without its row gets a failed row and a note on its ticket; the ticket's own deadline retries the work.
   * Absent: none of this.
   */
  workLog?: WorkLog;
  /** the worker runs that ended since this time with no work log row (workLog.ts workerRunsEndedSince). */
  endedWorkers?: (since: string) => { id: string; code: string; ended: string }[];
  /**
   * blueprint step 5 (tickets/librarian.ts sweepFiled): each request of his on a ticket this watcher imported from a
   * spine row gets the Librarian's ruling, once the desk had its chance. Returns how many it ruled. Absent: none of this.
   */
  ruleFiled?: () => number;
}

/** a ticket whose record had no card time is asked again after this long. */
const RECORD_RETRY_MS = 30 * 60_000;

export interface TicketWatchReport {
  at: string;
  checked: number;
  moved: number;
  retried: number;
  dead: number;
  /** stuck-list wakes sent this tick (at most WAKES_PER_TICK). */
  woken?: number;
  /** how long this tick took, start to end (ms): plain code and one database, never an LLM call (E948-S294 round 3). */
  ms?: number;
  /** where the time went (ms): reading tickets, reading cards, reconcile (with the detail), deadlines (with the wakes and prune). */
  phases?: TickPhases;
  /** ticket details written this pass (their ledger row changed). */
  detailed?: number;
  /** why this was a full pass (the quiet-minute signal that fired; "every tick" without the skip). */
  why?: string;
  /** quiet ticks skipped since this full pass (last() only). */
  skippedSince?: number;
  /** card-time look-ups waiting behind the passes. */
  recordWaiting?: number;
  /** what the sweep caught this pass. */
  swept?: SweepCount;
  errors: string[];
}

export interface TickPhases {
  ticketsMs: number;
  cardsMs: number;
  reconcileMs: number;
  deadlinesMs: number;
}

/** what the watcher costs, over its last ticks (his vn_a58b7ba9: "Every minute seems super heavy"). */
export interface TicketWatchCost {
  ticks: number;
  avgMs: number;
  maxMs: number;
  /** share of one CPU core the watcher takes at its one-minute pace, in percent. */
  coreSharePct: number;
  llmCalls: 0;
  since?: string;
  /** of those ticks: full passes, and quiet ticks skipped (read only the cheap signals). */
  fullPasses: number;
  skipped: number;
  avgMsFull: number;
  avgMsSkipped: number;
  /** the full passes' average time per part (ms). */
  avgPhasesMs?: TickPhases;
  /** ticks that came while a pass still ran and joined it instead of starting a second one (never overlap). */
  overlapped: number;
  /** card-time look-ups (git) done behind the passes since start, waiting now, and their total time (ms). */
  recordLookups: { done: number; waiting: number; totalMs: number };
  /** deadline actions (relaunch a worker, refresh a checkout, wake a manager) done one at a time behind the passes. */
  actions: { done: number; waiting: number; totalMs: number };
}

/** a full pass at least this often when the quiet-minute skip is on. */
export const FULL_EVERY_MS = 5 * 60_000;

/** the last ticks kept for the cost line (an hour at one a minute). */
const COST_TICKS = 60;

const CLOSED = /^(done|dropped|superseded|cancel+ed|closed|folded|moved|dismissed|parked|deferred|draft)\b/i;
/** a ticket filed at intake waits this long for the index to hold its row before "row gone" can close it. */
const GONE_GRACE_MS = 15 * 60_000;
/** what the card check holds back from his inbox (review/rows.ts VerdictKind): a held card gets an owner and a due time. */
export const HELD_KINDS: ReadonlySet<string> = new Set(["needs-evidence", "needs-rewriting", "fails-qc"]);
/**
 * the cards the card check holds now, by ticket key: a row waiting on him (in review, its evidence link checked or not
 * yet: `pending_live`) whose verdict is a hold. Production on 10 Dec held 12, every one `pending_live`.
 */
export function heldCards(items: { id: string; ref: string; repo: string; state: string; verdict: { kind: string; reason?: string; problems?: string[] } }[]): Map<string, CardSeen> {
  const out = new Map<string, CardSeen>();
  for (const i of items) {
    if (!i.ref || (i.state !== "review" && i.state !== "pending_live") || !HELD_KINDS.has(i.verdict.kind)) continue;
    out.set(ticketKey(i.repo, i.ref), { id: i.id, inInbox: false, held: (i.verdict.reason || i.verdict.problems?.[0] || i.verdict.kind).slice(0, 200) });
  }
  return out;
}
/** a card gone from his inbox without his press, still gone this long after its refresh: its manager is woken. */
export const CARD_LEFT_GRACE_MS = 2 * 60_000;
const CARD_LEFT = "its card left his inbox without his press";
const HELD = "held by the card check:";
const LATE = "late start:";
const NO_LOG = "no work log:";
/** a close that is his own press (approved, denied, his send-back), or a hand-on to another row: never chased. */
const HIS_PRESS = /\b(?:approved|denied|declined|relaunched|snoozed) by\b/i;
const HANDED_ON = /^(?:moved|folded|superseded|merged)\b|\b(?:folded|merged|moved)\s+(?:in)?to\b|\bsuperseded by\b|^done \(fed\b/i;
/** his words still open on a ticket: those since its card last reached him, else (a first round) his words it was filed with. */
export function openWords(q: Pick<QueueTicket, "inboxAt" | "comments" | "hisWords">, at: number): string {
  return q.inboxAt ? roundWords(q.comments, q.inboxAt, at) : q.hisWords;
}
/** at most this many stuck-list wakes a tick; the rest wait for the next tick. */
export const WAKES_PER_TICK = 2;
const mins = (ms: number) => Math.max(1, Math.round(ms / 60_000));

/** his snooze on the row (` — snoozed until: <date>` on its status) while it still runs, else undefined. */
export function snoozeOf(t: Ticket | undefined, now: number = Date.now()): string | undefined {
  const until = snoozeOfCell(t?.status ?? "");
  return until && snoozedNow(until, now) ? until : undefined;
}

/**
 * a dated wait the row's own status names (`monitoring (until 2026-12-10T12:00Z: …)`, `waiting (until …)`) while its date
 * is ahead, else undefined. A normal ticket on such a wait runs no step clock before the date: a row that sat on
 * `monitoring (until 10 Dec)` had the 200-minute working deadline queue a fresh worker every few hours, each briefed
 * that he had just sent the card back.
 */
const TIMED_WAIT = /^(?:monitoring|waiting)\s*\(\s*until:?\s+(\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2})?Z?)?)/i;
export function timedWaitOf(t: Pick<Ticket, "state" | "status"> | undefined, now: number = Date.now()): string | undefined {
  // the full status cell carries the date; the index's state is its first word only
  const m = TIMED_WAIT.exec((t?.status || t?.state || "").trim());
  if (!m) return undefined;
  const d = m[1];
  const ms = Date.parse(d.length === 10 ? `${d}T00:00:00Z` : /Z$/.test(d) ? d : `${d}Z`);
  return Number.isFinite(ms) && ms > now ? d : undefined;
}

/**
 * (the owner's yes 11 Dec, "the six stuck tickets moving again", after that day's health check): a row whose status says
 * it waits on him (`waiting`, `blocked` or `monitoring` naming one of his ask codes, like EPIC-925-A2 or E908-A8, or
 * his own answer, ask or stop, or his name) waits on his answer, not on the team. Six such rows ran the 200-minute
 * working clock, missed it three times and sat on the stuck list for two to three days, each re-woken for nothing.
 * Returns what it waits on (the ask code, else "his answer"), else undefined. The ask itself stays in his inbox.
 */
const WAITS_WORD = /^(?:waiting|blocked|monitoring|on hold|held)\b/i;
const ASK_CODE = /\b(?:EPIC-\d+|E\d+)-A\d+\b/;
const HIS = /\bhis\b[^.;)]{0,30}?\b(?:ask|answer|stop|choice|word|yes|press)\b/i;
const namesOwner = (s: string): boolean => {
  const name = (ownerName() || "").trim();
  const first = /^the\b/i.test(name) ? "" : name.split(/\s+/)[0];
  return !!first && first.length > 2 && new RegExp(`\\b${first.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(s);
};
export function waitsOnHimOf(t: (Pick<Ticket, "state" | "status"> & { deps?: string | null }) | undefined): string | undefined {
  const s = (t?.status || t?.state || "").trim();
  if (!WAITS_WORD.test(s)) return undefined;
  // a plain `blocked` whose ask sits only in Depends On waits on that ask too (15 Dec: such a row held its ticket
  // working through 3 missed deadlines, re-woken as stuck)
  const code = ASK_CODE.exec(s)?.[0] ?? ASK_CODE.exec(t?.deps || "")?.[0];
  if (code) return code;
  return HIS.test(s) || namesOwner(s) ? "his answer" : undefined;
}

/** where the ticket stands now, read from its row, its card and its worker run. */
export function observedState(t: Ticket | undefined, card: CardSeen | undefined, run: { alive: boolean } | undefined, now: number = Date.now()): TicketState {
  if (t && snoozeOf(t, now) && !CLOSED.test((t.state || t.status || "").trim())) return "snoozed";
  if (card?.inInbox) return "in_inbox";
  if (!t) return "closed";
  const s = (t.state || t.status || "").trim();
  if (CLOSED.test(s)) return "closed";
  if (/^review\b/i.test(s)) return "answer_ready";
  if (stageOfTicket(t) === "in work" || stageOfTicket(t) === "stuck" || run?.alive) return "working";
  return "received";
}

export function createTicketWatch(d: TicketWatchDeps) {
  const now = () => d.now?.() ?? new Date();
  let lastReport: TicketWatchReport | undefined;
  let skippedSince = 0;
  const took: { at: string; ms: number; full: boolean; phases?: TickPhases }[] = [];
  /** what the last full pass saw of the cheap signals (the quiet-minute skip compares against it). */
  let lastSeen: { at: string; version?: string; runs?: string; found?: number } | undefined;

  /**
   * why this tick must do the full pass, or undefined when nothing can have moved (a quiet minute). Any signal that
   * cannot be read says "full" (conservative).
   */
  function whyFull(at: Date): { why?: string; version?: string; runs?: string } {
    const q = d.quiet;
    if (!q) return { why: "every tick" };
    let version: string | undefined;
    let runs: string | undefined;
    try {
      version = q.indexVersion();
    } catch {
      return { why: "index version unreadable" };
    }
    try {
      runs = q.runsMark();
    } catch {
      return { why: "runs unreadable", version };
    }
    const sig = { version, runs };
    if (!lastSeen || !lastReport) return { why: "first tick", ...sig };
    if (version !== lastSeen.version) return { why: "a ticket row changed", ...sig };
    if (runs !== lastSeen.runs) return { why: "a worker run started or ended", ...sig };
    if (lookups.found !== (lastSeen.found ?? 0)) return { why: "a card time was found in the record", ...sig };
    if (actErrors.length || lastReport.errors.length || lastReport.moved || lastReport.retried || lastReport.dead) return { why: "the last pass moved, retried or failed", ...sig };
    if (at.getTime() - Date.parse(lastSeen.at) >= (q.fullEveryMs ?? FULL_EVERY_MS)) return { why: "five minutes since the last full pass", ...sig };
    try {
      const c = (q.clocks ?? d.queue.quiet)(lastSeen.at, at.toISOString());
      if (c.urgent > 0) return { why: "an open urgent ticket", ...sig };
      if (c.timers > 0) return { why: "a deadline, snooze or lease passed", ...sig };
    } catch {
      return { why: "ticket clocks unreadable", ...sig };
    }
    return sig;
  }
  /**
   * the record's kept answer for the ticket, read from the database (no git in the pass). A ticket never asked,
   * or whose "no card time" is older than RECORD_RETRY_MS, is queued for a look-up behind the passes; its answer is
   * used by the next pass (a found minute makes that pass full).
   */
  const waiting = new Map<string, Ticket>();
  const lookups = { done: 0, totalMs: 0, found: 0 };
  let draining: Promise<void> | undefined;
  /** the deadline actions, one at a time behind the passes, one per ticket at most (keyed by ticket id). */
  const pending = new Map<string, () => Promise<unknown>>();
  const acts = { done: 0, totalMs: 0 };
  const actErrors: string[] = [];
  let acting: Promise<void> | undefined;
  function later(id: string, run: () => Promise<unknown>): void {
    pending.set(id, run);
    acting ??= act().finally(() => (acting = undefined));
  }
  async function act(): Promise<void> {
    await Promise.resolve();
    for (let next = pending.entries().next(); !next.done; next = pending.entries().next()) {
      const [id, run] = next.value;
      const s = performance.now();
      try {
        await run();
      } catch (e) {
        if (actErrors.length < 20) actErrors.push(`${id}: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`);
      }
      acts.done++;
      acts.totalMs += performance.now() - s;
      pending.delete(id);
    }
  }
  function recordOf(key: string, t: Ticket, when: number): string | undefined {
    const had = d.queue.recordAnswer(key);
    if (had && (had.at || when - Date.parse(had.askedAt) < RECORD_RETRY_MS)) return had.at;
    if (!waiting.has(key)) waiting.set(key, t);
    draining ??= drain().finally(() => (draining = undefined));
    return had?.at;
  }
  /** one look-up at a time until none waits; each answer kept at once. */
  async function drain(): Promise<void> {
    await Promise.resolve();
    for (let next = waiting.entries().next(); !next.done; next = waiting.entries().next()) {
      const [key, t] = next.value;
      const s = performance.now();
      const at = await d.cardAtOf!(t).catch(() => undefined);
      lookups.done++;
      lookups.totalMs += performance.now() - s;
      try {
        d.queue.saveRecordAnswer(key, at, now().toISOString());
        if (at) lookups.found++;
      } catch {
        // kept in memory only: the next pass asks again
      }
      waiting.delete(key);
    }
  }

  /** one pass at a time: a tick that comes while a pass runs joins it. */
  let running: Promise<TicketWatchReport> | undefined;
  let overlapped = 0;
  function tick(): Promise<TicketWatchReport> {
    if (running) {
      overlapped++;
      return running;
    }
    running = pass().finally(() => (running = undefined));
    return running;
  }

  async function pass(): Promise<TicketWatchReport> {
    const started = performance.now();
    const at = now();
    const foundBefore = lookups.found;
    const go = whyFull(at);
    if (!go.why) {
      // a quiet minute: only the cheap signals were read
      skippedSince++;
      const ms = Math.round((performance.now() - started) * 100) / 100;
      took.push({ at: at.toISOString(), ms, full: false });
      if (took.length > COST_TICKS) took.shift();
      return { ...lastReport!, skippedSince };
    }
    const swept: SweepCount = { cardsLeft: 0, reopened: 0, held: 0, lateStarts: 0, unreported: 0, ...(d.workLog ? { noLog: 0 } : {}) };
    const r: TicketWatchReport = { at: at.toISOString(), checked: 0, moved: 0, retried: 0, dead: 0, detailed: 0, why: go.why, swept, errors: [] };
    /** the tickets whose card the card check holds this pass: past their due time their worker is started again. */
    const heldNow = new Set<string>();
    const err = (k: string, e: unknown) => r.errors.length < 20 && r.errors.push(`${k}: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`);
    const phases: TickPhases = { ticketsMs: 0, cardsMs: 0, reconcileMs: 0, deadlinesMs: 0 };
    let mark = performance.now();
    const lap = (k: keyof TickPhases) => {
      const t = performance.now();
      phases[k] = Math.round((t - mark) * 100) / 100;
      mark = t;
    };
    // a deadline action that failed behind the last pass shows on this report (and keeps this pass full)
    for (const e of actErrors.splice(0)) if (r.errors.length < 20) r.errors.push(e);
    let all: Ticket[] = [];
    let cards = new Map<string, CardSeen>();
    try {
      all = d.tickets();
    } catch (e) {
      err("tickets", e);
    }
    lap("ticketsMs");
    try {
      cards = await d.cards();
    } catch (e) {
      err("cards", e);
    }
    lap("cardsMs");
    const byKey = new Map(all.map((t) => [ticketKey(t.repo, t.id), t]));
    const indexed = new Set(all.map((t) => ticketKey(t.repo, "").slice(0, -1)));
    const since = new Date(at.getTime() - (d.days ?? 3) * 86_400_000).toISOString().slice(0, 16);
    // every open ticket, and every recent row carrying his request (a row folded into a ticket by its topic counts there);
    // new rows in the order they were made, so the first row of an explicit topic becomes its ticket
    const tickets = new Set<string>(d.queue.list({ open: true, test: true }).map((q) => q.id));
    const fresh = [...byKey].filter(([, t]) => {
      const recent = (t.made ?? "").slice(0, 16) >= since || (t.last_moved ?? "").slice(0, 16) >= since;
      return recent && (!d.inScope || d.inScope(t)) && (t.his_words.length > 0 || rowLabelledUrgent(t.title ?? "", t.his_words.join(" \n ")));
    });
    fresh.sort(([, a], [, b]) => (a.made ?? "").localeCompare(b.made ?? ""));
    for (const [k] of fresh) tickets.add(d.queue.resolve(k) ?? k);
    // every request of his: a closed ticket whose row now carries a request id it did not know is read too (an old row)
    try {
      const known = d.queue.byKey();
      for (const [k, t] of byKey) {
        const q = known.get(k);
        if (q?.state !== "closed" || (d.inScope && !d.inScope(t))) continue;
        if (requestIdsIn(t.title ?? "", t.his_words.join(" \n ")).some((x) => !q.requestIds.includes(x))) tickets.add(k);
      }
    } catch (e) {
      err("requests", e);
    }
    /** c. the sweep of one ticket, after its reconcile: `had` is the ticket before this pass, `after` now. */
    const sweep = (had: QueueTicket, after: QueueTicket, x: { t?: Ticket; own?: Ticket; card?: CardSeen; heldBy?: string; newIds: string[]; cardLeft: boolean; imported: boolean; run?: { id: string; alive: boolean; started?: string; ended?: string } }) => {
      const id = had.id;
      const t = at.getTime();
      // a card waiting on him that left his inbox without his press: its checkout refreshed at once, then its manager
      if (x.cardLeft) {
        swept.cardsLeft++;
        d.queue.comment(id, { by: "queue", text: `${CARD_LEFT} (its row still waits on him): its checkout refreshed at once to bring it back` });
        later(id, () => d.refresh(after));
      } else if (after.state === "answer_ready" && !x.card && !x.heldBy && !after.deadAt && t - Date.parse(after.stateSince) >= CARD_LEFT_GRACE_MS) {
        const ev = d.queue.events(id).filter((e) => e.to === "answer_ready" && e.at === after.stateSince).at(-1);
        if (ev?.why === CARD_LEFT) d.queue.chase(id, "card-left", `${CARD_LEFT} ${mins(t - Date.parse(after.stateSince))} minutes ago and is still gone after its checkout was refreshed`, at);
      }
      // a card the card check holds: an owner and a due time, noted once; past it its worker is started again
      if (x.heldBy) {
        heldNow.add(id);
        if (!had.comments.some((c) => c.by === "queue" && c.text.startsWith(HELD))) {
          swept.held++;
          d.queue.comment(id, { by: "queue", text: `${HELD} ${x.heldBy.slice(0, 160)}; owner ${after.owner || "its Delivery Manager"}, due ${(after.deadlineAt ?? "").slice(11, 16)}Z` });
        }
      }
      // a request of his that landed on a closed row reopens it
      if (x.newIds.length) {
        swept.reopened++;
        const why = `his request ${x.newIds.join(", ")} landed on the closed row ${had.code}`;
        d.queue.comment(id, { by: "queue", text: `${why}: reopened for it` });
        if (d.reopen) later(id, async () => void ((await d.reopen!(after, why)) === false && d.queue.chase(id, "request-on-closed", `${why}, and the row could not be reopened`, now())));
        else d.queue.chase(id, "request-on-closed", why, at);
      }
      // a row carrying his request closed with no card reaching him and no press of his: it never reported back
      const status = (x.own?.status || x.own?.state || "").trim();
      const reached = !!had.inboxAt && had.inboxAt >= (had.roundAt ?? had.filedAt);
      if (had.state !== "closed" && after.state === "closed" && !x.imported && x.own && CLOSED.test(status) && (had.requestIds.length > 0 || !!had.hisWords.trim()) && !reached && !HIS_PRESS.test(status) && !HANDED_ON.test(status)) {
        if (d.queue.chase(id, "unreported", `his request${had.requestIds.length ? ` ${had.requestIds.join(", ")}` : ""} never reported back: its row closed ("${status.slice(0, 80)}") with no card reaching him and no press of his`, at)) swept.unreported++;
      }
      // an urgent request with no worker started by its due time: a late start, caught once a round (its manager woken,
      // unless the stuck list already woke it this round); the retries go on
      if (after.urgency === "urgent" && (after.state === "received" || after.state === "working") && !after.test) {
        const round = after.roundAt ?? after.filedAt;
        // a run whose start is not known counts as started (never a false alarm)
        const started = !!x.run && (x.run.alive || !x.run.started || Date.parse(x.run.started) >= Date.parse(round));
        const lease = after.leaseUntil ? Date.parse(/T\d\d:\d\d$/.test(after.leaseUntil) ? `${after.leaseUntil}Z` : after.leaseUntil) : NaN;
        const told = (after.wokeAt ?? "") >= round || after.comments.some((c) => c.by === "queue" && c.text.startsWith(LATE) && c.at >= round);
        if (!started && !(lease > t) && t > Date.parse(after.dueAt) && !told) {
          swept.lateStarts++;
          const why = `${LATE} no worker started on his urgent request in ${mins(t - Date.parse(round))} minutes (due ${after.dueAt.slice(11, 16)}Z)`;
          d.queue.comment(id, { by: "queue", text: why });
          const text = [
            `Ticket ${after.code} in ${after.repo} ("${after.title.slice(0, 160)}"), the console's sweeper caught it: ${why}.`,
            `Start its worker now, or write on the row in its spine${after.spine ? ` (${after.spine})` : ""} what holds it. Never start a second worker if one is still on it.`,
          ].join("\n");
          later(`${id}#late`, () => d.wake(after, text, `ticket-sweep:${id}:late-start:${round}`.slice(0, 120)));
        }
      }
    };
    // a. reconcile
    for (const k of tickets) {
      try {
        r.checked++;
        let had = d.queue.get(k);
        let imported = false;
        if (!had) {
          const t = byKey.get(k);
          if (!t || (d.inScope && !d.inScope(t))) continue;
          const words = t.his_words.join(" \n ");
          const filed = d.queue.file({ repo: t.repo, code: t.id, ...(t.spine ? { spine: t.spine } : {}), title: t.title ?? t.id, urgent: rowLabelledUrgent(t.title ?? "", words) || !!cards.get(k)?.urgent, ...(words ? { words } : {}), requestIds: requestIdsIn(t.title ?? "", words), test: isTestRow({ repo: t.repo, ref: t.id, title: t.title ?? "" }), ...(t.req ? { req: t.req } : {}), imported: true, ...(t.made ? { filedAt: /T/.test(t.made) ? t.made.replace(/Z?$/, "Z") : `${t.made}T00:00:00Z` } : {}) });
          if (filed.id !== k) continue; // folded into the open ticket of its topic: that ticket's pass reads it
          had = filed;
          imported = true;
        }
        // a row of the team that names a requirement of its own was folded in by its request alone (the index cut its
        // "Req:" off the title, so four follow-up tickets of one card note held their parent's card at "received"
        // and woke a worker for it): it leaves this ticket, and the next pass files it on its requirement's ticket
        // a requirement's ticket (topic req:<X>) also lets go of a member whose own requirement is not X, or that names
        // none: a reader row sat on a done R12 ticket by his request id alone and held it "working"
        const ownReq = /^req:(.+)$/.exec(had.topic ?? "")?.[1];
        for (const m of had.also) {
          const mt = byKey.get(m);
          const req = mt?.req;
          if (req && had.topic !== `req:${req}` && byKey.get(had.id)?.req !== req && d.queue.split(had.id, m, `it names ${req}, a requirement of its own`)) swept.split = (swept.split ?? 0) + 1;
          else if (mt && ownReq && req !== ownReq && d.queue.split(had.id, m, req ? `it names ${req}, not ${ownReq}` : `it names no requirement, this ticket is ${ownReq}`)) swept.split = (swept.split ?? 0) + 1;
        }
        had = d.queue.get(had.id) ?? had;
        // each member row's state now; the ticket stands at the least advanced open one (closed when all are)
        const seen: { key: string; t?: Ticket; card?: CardSeen; run?: { id: string; alive: boolean }; state: TicketState }[] = [];
        for (const m of [had.id, ...had.also]) {
          const t = byKey.get(m);
          const card = cards.get(m);
          if (!t) {
            // a row gone from the index is closed, once the index holds its repo and the intake grace is over
            if (card?.inInbox) seen.push({ key: m, card, state: "in_inbox" });
            else if (indexed.has(m.split("/")[0]) && at.getTime() - Date.parse(had.filedAt) >= GONE_GRACE_MS) seen.push({ key: m, state: "closed" });
            continue;
          }
          // the scope decides which rows the watcher files, never which filed tickets it follows: an urgent request of his filed
          // on a row of another world's repo was skipped here every pass, so its card reached him in 25 minutes while the
          // ticket stood at "received", took three retries, went on the stuck list and read lost. The ticket's own row is
          // always read; a folded member of another world still is not.
          if (d.inScope && !d.inScope(t) && m !== had.id) continue;
          const run = d.runOf(t.repo, t.id);
          seen.push({ key: m, t, card, run, state: observedState(t, card, run, at.getTime()) });
        }
        if (!seen.length) continue;
        const live = seen.filter((x) => x.state !== "closed");
        const lead = live.length ? live.reduce((a, b) => (ORDER.indexOf(b.state) < ORDER.indexOf(a.state) ? b : a)) : seen[0];
        const own = seen.find((x) => x.key === had!.id)?.t;
        const words = (own?.his_words ?? []).join(" \n ");
        const card = seen.find((x) => x.card?.inInbox)?.card;
        const t = lead.t;
        const lease = (/lease until:?\s*(\S+)/i.exec(t?.owner ?? "")?.[1] ?? t?.lease_until ?? "").replace(/[,;)]$/, "");
        const state0 = live.length ? lead.state : "closed";
        const urgent = seen.some((x) => rowLabelledUrgent(x.t?.title ?? "", (x.t?.his_words ?? []).join(" \n ")) || !!x.card?.urgent);
        // a normal ticket whose row waits on a date of its own: no step clock before it (an urgent one keeps its clock)
        const waitUntil = state0 === "working" && !urgent && had.urgency !== "urgent" && !lead.run?.alive ? timedWaitOf(t, at.getTime()) : undefined;
        // a normal ticket whose row waits on his ask or his stop: no step clock, off the stuck list, until its row moves
        const onHim = !waitUntil && state0 === "working" && !urgent && had.urgency !== "urgent" && !lead.run?.alive ? waitsOnHimOf(t) : undefined;
        // an urgent ticket whose row waits on one of his ask codes is answered in his inbox: the ask is its card there (11 Dec:
        // a note of his answered in 3 min by an ask, yet "working" for 40 h, on the stuck list, three workers re-woken for
        // nothing, read late and lost); a vague wait on him with no ask code keeps the urgent clock
        const askOf = state0 === "working" && (urgent || had.urgency === "urgent") && !lead.run?.alive ? waitsOnHimOf(t) : undefined;
        const onAsk = askOf && askOf !== "his answer" ? askOf : undefined;
        const state: TicketState = waitUntil || onHim ? "snoozed" : onAsk ? "in_inbox" : state0;
        const cardAt = d.cardAtOf && own && d.queue.needsRecord(had.id) ? recordOf(had.id, own, at.getTime()) : undefined;
        // the sweep reads what the ticket was before this pass: a request new on a closed row, a card gone, a card held
        const heldBy = state === "answer_ready" && !card ? seen.find((x) => x.card?.held)?.card?.held : undefined;
        const firstHeld = !!heldBy && !had.comments.some((c) => c.by === "queue" && c.text.startsWith(HELD));
        const rowOwner = ((t?.owner ?? "").split(/\s+—\s+|\s+-\s+lease\b/)[0] ?? "").trim().slice(0, 120);
        const newIds = had.state === "closed" && state === "closed" && own ? requestIdsIn(own.title ?? "", words).filter((x) => !had!.requestIds.includes(x)) : [];
        const cardLeft = had.state === "in_inbox" && state === "answer_ready" && !card && !heldBy;
        const after = d.queue.observe(had.id, {
          state,
          owner: lead.run?.alive ? lead.run.id : state === "working" ? (t?.owner ?? "").slice(0, 120) : heldBy ? rowOwner || "its Delivery Manager" : "",
          // first seen held: due within the hold limit (later passes leave the deadline to the retries)
          ...(firstHeld ? { dueBy: new Date(at.getTime() + holdLimitMs(urgent || had.urgency === "urgent")).toISOString() } : {}),
          leaseUntil: lease,
          ...(card ? { cardId: card.id, ...(card.link ? { cardLink: card.link } : {}) } : {}),
          ...(own?.title ? { title: own.title } : {}),
          urgent,
          requestIds: requestIdsIn(own?.title ?? "", words),
          why: imported ? "imported" : !t ? "row gone" : cardLeft ? CARD_LEFT : waitUntil ? `its row waits until ${waitUntil}` : onHim ? `its row waits on him: ${onHim}` : onAsk ? `its row waits on his ask ${onAsk}, in his inbox` : state === "snoozed" ? `he snoozed its card until ${snoozeOf(t, at.getTime())}` : state === "in_inbox" ? "its card is in his inbox" : `row ${(t.state || t.status || "").slice(0, 60)}`,
          imported,
          ...(cardAt ? { cardAt } : {}),
          ...(waitUntil ? { snoozedUntil: waitUntil } : onHim ? {} : state === "snoozed" && lead.t ? { snoozedUntil: snoozeOf(lead.t, at.getTime()) } : {}),
        });
        if (after && after.state !== had.state) r.moved++;
        // the ticket's own row in full (every column of its ledger line), written only when a cell changed
        if (d.detailOf && own) {
          const cells = d.detailOf(own);
          if (cells && d.queue.setDetail(had.id, cells)) r.detailed!++;
        }
        // a held card that reached him past its hold: the gate's findings go on the ticket once
        for (const x of seen) {
          const landed = x.card?.landed;
          if (landed && after && !d.queue.get(had.id)!.comments.some((c) => c.by === "review gate" && c.text === landed.replace(/\s+/g, " ").trim().slice(0, 300))) d.queue.comment(had.id, { by: "review gate", text: landed });
        }
        if (after) sweep(had, after, { t, own, card, heldBy, newIds, cardLeft, imported, run: lead.run });
      } catch (e) {
        err(k, e);
      }
    }
    lap("reconcileMs");
    // the work log (blueprint step 4): every worker run that ended without its row gets a failed row, so it
    // cannot pass as done; the ticket's own deadline below retries the work (no second clock)
    if (d.workLog && d.endedWorkers) {
      try {
        const wl = d.workLog;
        const from = new Date(Math.max(Date.parse(wl.since()), at.getTime() - 2 * 86_400_000)).toISOString();
        for (const w of d.endedWorkers(from)) {
          const q = [...d.queue.byKey().values()].filter((x) => x.code === w.code).sort((x, y) => y.updatedAt.localeCompare(x.updatedAt))[0];
          if (!wl.writeFailed({ runId: w.id, code: w.code, ...(q ? { key: q.id } : {}), role: WORKER_ROLE, endedAt: w.ended })) continue;
          swept.noLog = (swept.noLog ?? 0) + 1;
          if (q) d.queue.comment(q.id, { by: "queue", text: `${NO_LOG} run ${w.id} ended without its work log row: a failed row written; the ticket's deadline retries it` });
        }
      } catch (e) {
        err("work log", e);
      }
    }
    // a ticket whose own row closed while a row folded into it (by his request id) stays open: its retry works that open
    // row, never the closed one (15 Dec: four workers launched on a closed row because a ready row quoting the same
    // grant of his was folded into its ticket)
    if (d.ruleFiled) {
      try {
        swept.ruled = d.ruleFiled();
      } catch (e) {
        err("librarian", e);
      }
    }
    const isClosed = (t: Ticket) => CLOSED.test((t.state || t.status || "").trim());
    const openMemberOf = (q: QueueTicket): QueueTicket => {
      const own = byKey.get(q.id);
      if (!own || !isClosed(own)) return q;
      const open = q.also.map((m) => byKey.get(m)).filter((t): t is Ticket => !!t && !isClosed(t));
      const pick = open.find((t) => observedState(t, undefined, undefined, at.getTime()) === "received") ?? open[0];
      return pick ? { ...q, repo: pick.repo, code: pick.id, spine: pick.spine ?? undefined, title: pick.title ?? q.title } : q;
    };
    // b. the deadlines: urgent first. The pass only decides; the action itself (a worker launch, a git pull, a wake)
    // runs behind it, one at a time (after a restart these waited inside the pass, 7 s on average)
    for (const q of d.queue.due(at)) {
      try {
        if (pending.has(q.id)) continue; // its last action still runs: the deadline waits for the next pass
        const x = d.queue.retry(q.id, at);
        if (!x) continue;
        r.retried++;
        if (x.dead) {
          r.dead++;
          continue; // its wake comes below, at most WAKES_PER_TICK a tick
        }
        // a retry is briefed only with his words still open: a request whose card already reached him never restarts a round
        const words = openWords(x.row, at.getTime());
        const row = openMemberOf(words === x.row.hisWords ? x.row : { ...x.row, hisWords: words });
        if (q.state === "received") later(q.id, () => d.queueRow(row));
        else if (q.state === "working") {
          const t = byKey.get(ticketKey(row.repo, row.code));
          const waits = t ? stageOfTicket(t) === "stuck" : false; // it waits on an answer: the retries count, no new worker
          // a lease still running on the row: a run the console did not launch (a thread, a manager) may hold it
          const leased = q.leaseUntil ? Date.parse(/T\d\d:\d\d$/.test(q.leaseUntil) ? `${q.leaseUntil}Z` : q.leaseUntil) > at.getTime() : false;
          if (!waits && !leased && !d.runOf(row.repo, row.code)?.alive) later(q.id, () => d.queueRow(row));
        } else if (q.state === "answer_ready" && heldNow.has(q.id)) later(q.id, () => d.queueRow(row)); // the held card is fixed by its worker
        else if (q.state === "answer_ready") later(q.id, () => d.refresh(x.row));
      } catch (e) {
        err(q.id, e);
      }
    }
    // c. the stuck list: its Delivery Manager woken once per ticket, at most WAKES_PER_TICK a tick (urgent first; never TEST)
    let woken = 0;
    for (const q of d.queue.unwoken()) {
      if (woken >= WAKES_PER_TICK) break;
      if (pending.has(q.id)) continue;
      try {
        const step = { received: "waiting for a worker", working: "in work", answer_ready: "its card waiting to reach his inbox" }[q.state as "received" | "working" | "answer_ready"] ?? q.state;
        if (q.stuckWhy) {
          // the sweep's own catch: its reason, and one wake per catch and round
          const kind = q.stuckWhy.split(":")[0]!;
          const text = [
            `Ticket ${q.code} in ${q.repo} ("${q.title.slice(0, 160)}"), the console's sweeper caught it: ${q.stuckWhy.slice(kind.length + 1).trim()} (${q.urgency}, now ${step}).`,
            `Bring it back to him now: his request must come back as one card in his inbox. Write on the row in its spine${q.spine ? ` (${q.spine})` : ""} what held it and what you did. Never start a second worker if one is still on it.`,
          ].join("\n");
          later(q.id, () => d.wake(q, text, `ticket-sweep:${q.id}:${kind}:${q.roundAt ?? q.filedAt}`.slice(0, 120)).then(() => d.queue.markWoke(q.id)));
          woken++;
          continue;
        }
        const text = [
          `Ticket ${q.code} in ${q.repo} ("${q.title.slice(0, 160)}") is stuck: ${step} for ${mins(at.getTime() - Date.parse(q.stateSince))} minutes, asked ${mins(at.getTime() - Date.parse(q.roundAt ?? q.filedAt))} minutes ago in this round (${q.urgency}), and missed its deadline ${MAX_TRIES} times. The console's ticket queue put it on the stuck list.`,
          `Find why it does not move and unstick it now. Write the stall on the row in its spine${q.spine ? ` (${q.spine})` : ""}: what held it and what you did. Never start a second worker if one is still on it.`,
        ].join("\n");
        // marked woken only once the wake went out; until then pending keeps the next pass from waking it twice
        later(q.id, () => d.wake(q, text, `ticket-stuck:${q.id}:${q.stateSince}`.slice(0, 120)).then(() => d.queue.markWoke(q.id)));
        woken++;
      } catch (e) {
        err(q.id, e);
      }
    }
    r.woken = woken;
    try {
      d.queue.prune();
    } catch (e) {
      err("prune", e);
    }
    lap("deadlinesMs");
    r.phases = phases;
    r.ms = Math.round(performance.now() - started);
    took.push({ at: r.at, ms: r.ms, full: true, phases });
    if (took.length > COST_TICKS) took.shift();
    skippedSince = 0;
    r.skippedSince = 0;
    r.recordWaiting = waiting.size;
    lastReport = r;
    lastSeen = { at: r.at, found: foundBefore, ...(go.version !== undefined ? { version: go.version } : {}), ...(go.runs !== undefined ? { runs: go.runs } : {}) };
    return r;
  }

  /** the watcher's cost over its last ticks, at the pace it runs (ms between ticks, 60 000 by default). */
  function cost(everyMs = 60_000): TicketWatchCost {
    const n = took.length;
    const avgOf = (xs: { ms: number }[]) => (xs.length ? xs.reduce((a, b) => a + b.ms, 0) / xs.length : 0);
    const r2 = (x: number) => Math.round(x * 100) / 100;
    const avg = avgOf(took);
    const full = took.filter((x) => x.full);
    const quiet = took.filter((x) => !x.full);
    const ph = full.filter((x) => x.phases);
    const avgPhase = (k: keyof TickPhases) => r2(ph.reduce((a, b) => a + b.phases![k], 0) / ph.length);
    return {
      ticks: n,
      avgMs: Math.round(avg),
      maxMs: n ? Math.max(...took.map((x) => x.ms)) : 0,
      coreSharePct: Math.round((avg / everyMs) * 10_000) / 100,
      llmCalls: 0,
      ...(n ? { since: took[0]!.at } : {}),
      fullPasses: full.length,
      skipped: quiet.length,
      avgMsFull: r2(avgOf(full)),
      avgMsSkipped: r2(avgOf(quiet)),
      overlapped,
      recordLookups: { done: lookups.done, waiting: waiting.size, totalMs: Math.round(lookups.totalMs) },
      actions: { done: acts.done, waiting: pending.size, totalMs: Math.round(acts.totalMs) },
      ...(ph.length ? { avgPhasesMs: { ticketsMs: avgPhase("ticketsMs"), cardsMs: avgPhase("cardsMs"), reconcileMs: avgPhase("reconcileMs"), deadlinesMs: avgPhase("deadlinesMs") } } : {}),
    };
  }

  /** the last FULL pass's report, with how many quiet ticks were skipped since. */
  const last = (): TicketWatchReport | undefined => (lastReport ? { ...lastReport, skippedSince } : undefined);

  /** the card-time look-ups and deadline actions waiting now, done (tests and a clean stop). */
  const settled = async (): Promise<void> => {
    while (draining || acting) await Promise.all([draining, acting]);
  };

  return { tick, last, cost, settled };
}

/** the newest worker run the console launched for a row (cycle_worker_launch), alive while it has not ended (6 h at most). */
export function workerRunOf(db: DB, code: string, now: number = Date.now()): { id: string; alive: boolean; started?: string } | undefined {
  try {
    const r = db
      .prepare("SELECT r.id AS id, r.ended_at AS ended, r.started_at AS started FROM cycle_worker_launch w JOIN runs r ON r.id = w.run_id WHERE w.ticket = ? ORDER BY w.created_at DESC LIMIT 1")
      .get(code) as { id: string; ended: string | null; started: string | null } | undefined;
    if (!r) return undefined;
    const fresh = !r.started || now - Date.parse(r.started) < 6 * 60 * 60_000;
    return { id: r.id, alive: !r.ended && fresh, ...(r.started ? { started: r.started } : {}), ...(r.ended ? { ended: r.ended } : {}) };
  } catch {
    return undefined;
  }
}
