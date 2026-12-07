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
}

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
  errors: string[];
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
}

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
  const took: { at: string; ms: number }[] = [];

  async function tick(): Promise<TicketWatchReport> {
    const started = performance.now();
    const at = now();
    const r: TicketWatchReport = { at: at.toISOString(), checked: 0, moved: 0, retried: 0, dead: 0, errors: [] };
    const err = (k: string, e: unknown) => r.errors.length < 20 && r.errors.push(`${k}: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`);
    let all: Ticket[] = [];
    let cards = new Map<string, CardSeen>();
    try {
      all = d.tickets();
    } catch (e) {
      err("tickets", e);
    }
    try {
      cards = await d.cards();
    } catch (e) {
      err("cards", e);
    }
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
        const state = live.length ? lead.state : "closed";
        const after = d.queue.observe(had.id, {
          state,
          owner: lead.run?.alive ? lead.run.id : state === "working" ? (t?.owner ?? "").slice(0, 120) : "",
          leaseUntil: lease,
          ...(card ? { cardId: card.id, ...(card.link ? { cardLink: card.link } : {}) } : {}),
          ...(own?.title ? { title: own.title } : {}),
          urgent: seen.some((x) => rowLabelledUrgent(x.t?.title ?? "", (x.t?.his_words ?? []).join(" \n ")) || !!x.card?.urgent),
          requestIds: requestIdsIn(own?.title ?? "", words),
          why: imported ? "imported" : !t ? "row gone" : state === "snoozed" ? `he snoozed its card until ${snoozeOf(t, at.getTime())}` : state === "in_inbox" ? "its card is in his inbox" : `row ${(t.state || t.status || "").slice(0, 60)}`,
          imported,
          ...(state === "snoozed" && lead.t ? { snoozedUntil: snoozeOf(lead.t, at.getTime()) } : {}),
        });
        if (after && after.state !== had.state) r.moved++;
        // a held card that reached him past its hold: the gate's findings go on the ticket once
        for (const x of seen) {
          const landed = x.card?.landed;
          if (landed && after && !d.queue.get(had.id)!.comments.some((c) => c.by === "review gate" && c.text === landed.replace(/\s+/g, " ").trim().slice(0, 300))) d.queue.comment(had.id, { by: "review gate", text: landed });
        }
      } catch (e) {
        err(k, e);
      }
    }
    // b. the deadlines: urgent first
    for (const q of d.queue.due(at)) {
      try {
        const x = d.queue.retry(q.id, at);
        if (!x) continue;
        r.retried++;
        if (x.dead) {
          r.dead++;
          continue; // its wake comes below, at most WAKES_PER_TICK a tick
        }
        if (q.state === "received") await d.queueRow(x.row);
        else if (q.state === "working") {
          const t = byKey.get(q.id);
          const waits = t ? stageOfTicket(t) === "stuck" : false; // it waits on an answer: the retries count, no new worker
          // a lease still running on the row: a run the console did not launch (a thread, a manager) may hold it
          const leased = q.leaseUntil ? Date.parse(/T\d\d:\d\d$/.test(q.leaseUntil) ? `${q.leaseUntil}Z` : q.leaseUntil) > at.getTime() : false;
          if (!waits && !leased && !d.runOf(q.repo, q.code)?.alive) await d.queueRow(x.row);
        } else if (q.state === "answer_ready") await d.refresh(x.row);
      } catch (e) {
        err(q.id, e);
      }
    }
    // c. the stuck list: its Delivery Manager woken once per ticket, at most WAKES_PER_TICK a tick (urgent first; never TEST)
    let woken = 0;
    for (const q of d.queue.unwoken()) {
      if (woken >= WAKES_PER_TICK) break;
      try {
        const step = { received: "waiting for a worker", working: "in work", answer_ready: "its card waiting to reach his inbox" }[q.state as "received" | "working" | "answer_ready"] ?? q.state;
        const text = [
          `Ticket ${q.code} in ${q.repo} ("${q.title.slice(0, 160)}") is stuck: ${step} for ${mins(at.getTime() - Date.parse(q.stateSince))} minutes, filed ${mins(at.getTime() - Date.parse(q.filedAt))} minutes ago (${q.urgency}), and missed its deadline ${MAX_TRIES} times. The console's ticket queue put it on the stuck list.`,
          `Find why it does not move and unstick it now. Write the stall on the row in its spine${q.spine ? ` (${q.spine})` : ""}: what held it and what you did. Never start a second worker if one is still on it.`,
        ].join("\n");
        await d.wake(q, text, `ticket-stuck:${q.id}:${q.stateSince}`.slice(0, 120));
        d.queue.markWoke(q.id);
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
    r.ms = Math.round(performance.now() - started);
    took.push({ at: r.at, ms: r.ms });
    if (took.length > COST_TICKS) took.shift();
    lastReport = r;
    return r;
  }

  /** the watcher's cost over its last ticks, at the pace it runs (ms between ticks, 60 000 by default). */
  function cost(everyMs = 60_000): TicketWatchCost {
    const n = took.length;
    const sum = took.reduce((a, b) => a + b.ms, 0);
    const avg = n ? sum / n : 0;
    return { ticks: n, avgMs: Math.round(avg), maxMs: n ? Math.max(...took.map((x) => x.ms)) : 0, coreSharePct: Math.round((avg / everyMs) * 10_000) / 100, llmCalls: 0, ...(n ? { since: took[0]!.at } : {}) };
  }

  return { tick, last: () => lastReport, cost };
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
