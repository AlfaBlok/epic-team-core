import type { DB } from "../db.js";
import { isTestRow } from "../review/queueNow.js";
import { snoozedNow } from "../inbox/asks.js";
import { rowLabelledUrgent } from "../review/ready.js";
import { snoozeOfCell } from "../review/rows.js";
import { stageOfTicket } from "../review/urgentInWork.js";
import type { Ticket } from "./ticketIndex.js";
import { MAX_TRIES, requestIdsIn, ticketKey, type QueueTicket, type TicketQueue, type TicketState } from "./ticketQueue.js";

const ORDER: TicketState[] = ["received", "working", "answer_ready", "snoozed", "in_inbox", "closed"];

/**
 * E948-S294: the one owner of every ticket (the owner, 7 Dec: "there is some guy that is owning the ticket ... making sure
 * it doesn't disappear"). Each tick:
 *  a. reconcile: every ticket carrying his request is filed, and moved to the state its spine row, his inbox and the
 *     worker runs show now (the spine is the record; this only reads it);
 *  b. every ticket past its step's deadline gets one more try (queue a worker again, refresh a stale checkout); the third
 *     miss puts it on the stuck list and wakes its Delivery Manager once, asking it to write the stall on the row.
 * The watcher never writes a spine itself. One bad ticket never stops the pass.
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
}

export interface TicketWatchDeps {
  queue: TicketQueue;
  /** the ticket index's tickets (every state: a closed one closes its ticket). */
  tickets: () => Ticket[];
  /** the cards his inbox (and the TEST list) shows now, by ticketKey. */
  cards: () => Promise<Map<string, CardSeen>>;
  /** the newest worker run for the row: alive while it has not ended. */
  runOf: (repo: string, code: string) => { id: string; alive: boolean } | undefined;
  /** queue one worker for the ticket (queueNow, why "relaunched"; it answers a run already queued). */
  queueRow: (t: QueueTicket) => Promise<unknown>;
  /** pull the ticket's checkout and refresh the ticket index for it, so a card behind a stale checkout appears. */
  refresh: (t: QueueTicket) => Promise<unknown>;
  /** wake the row's Delivery Manager once (idempotency key). */
  wake: (t: QueueTicket, text: string, key: string) => Promise<unknown>;
  now?: () => Date;
  /** the tickets this console watches (its home world's: only its inbox is read); every ticket when absent. */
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
    const r: TicketWatchReport = { at: at.toISOString(), checked: 0, moved: 0, retried: 0, dead: 0, detailed: 0, why: go.why, errors: [] };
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
          const filed = d.queue.file({ repo: t.repo, code: t.id, ...(t.spine ? { spine: t.spine } : {}), title: t.title ?? t.id, urgent: rowLabelledUrgent(t.title ?? "", words) || !!cards.get(k)?.urgent, ...(words ? { words } : {}), requestIds: requestIdsIn(t.title ?? "", words), test: isTestRow({ repo: t.repo, ref: t.id, title: t.title ?? "" }), imported: true, ...(t.made ? { filedAt: /T/.test(t.made) ? t.made.replace(/Z?$/, "Z") : `${t.made}T00:00:00Z` } : {}) });
          if (filed.id !== k) continue; // folded into the open ticket of its topic: that ticket's pass reads it
          had = filed;
          imported = true;
        }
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
          if (d.inScope && !d.inScope(t)) continue;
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
        const state: TicketState = waitUntil ? "snoozed" : state0;
        const cardAt = d.cardAtOf && own && d.queue.needsRecord(had.id) ? recordOf(had.id, own, at.getTime()) : undefined;
        const after = d.queue.observe(had.id, {
          state,
          owner: lead.run?.alive ? lead.run.id : state === "working" ? (t?.owner ?? "").slice(0, 120) : "",
          leaseUntil: lease,
          ...(card ? { cardId: card.id, ...(card.link ? { cardLink: card.link } : {}) } : {}),
          ...(own?.title ? { title: own.title } : {}),
          urgent,
          requestIds: requestIdsIn(own?.title ?? "", words),
          why: imported ? "imported" : !t ? "row gone" : waitUntil ? `its row waits until ${waitUntil}` : state === "snoozed" ? `he snoozed its card until ${snoozeOf(t, at.getTime())}` : state === "in_inbox" ? "its card is in his inbox" : `row ${(t.state || t.status || "").slice(0, 60)}`,
          imported,
          ...(cardAt ? { cardAt } : {}),
          ...(waitUntil ? { snoozedUntil: waitUntil } : state === "snoozed" && lead.t ? { snoozedUntil: snoozeOf(lead.t, at.getTime()) } : {}),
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
      } catch (e) {
        err(k, e);
      }
    }
    lap("reconcileMs");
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
        if (q.state === "received") later(q.id, () => d.queueRow(x.row));
        else if (q.state === "working") {
          const t = byKey.get(q.id);
          const waits = t ? stageOfTicket(t) === "stuck" : false; // it waits on an answer: the retries count, no new worker
          // a lease still running on the row: a run the console did not launch (a thread, a manager) may hold it
          const leased = q.leaseUntil ? Date.parse(/T\d\d:\d\d$/.test(q.leaseUntil) ? `${q.leaseUntil}Z` : q.leaseUntil) > at.getTime() : false;
          if (!waits && !leased && !d.runOf(q.repo, q.code)?.alive) later(q.id, () => d.queueRow(x.row));
        } else if (q.state === "answer_ready") later(q.id, () => d.refresh(x.row));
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
export function workerRunOf(db: DB, code: string, now: number = Date.now()): { id: string; alive: boolean } | undefined {
  try {
    const r = db
      .prepare("SELECT r.id AS id, r.ended_at AS ended, r.started_at AS started FROM cycle_worker_launch w JOIN runs r ON r.id = w.run_id WHERE w.ticket = ? ORDER BY w.created_at DESC LIMIT 1")
      .get(code) as { id: string; ended: string | null; started: string | null } | undefined;
    if (!r) return undefined;
    const fresh = !r.started || now - Date.parse(r.started) < 6 * 60 * 60_000;
    return { id: r.id, alive: !r.ended && fresh };
  } catch {
    return undefined;
  }
}
