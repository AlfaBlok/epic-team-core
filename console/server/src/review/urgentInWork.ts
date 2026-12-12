import { spawnSync } from "node:child_process";
import { cutUrgentLead, rowLabelledUrgent } from "./ready.js";
import type { Ticket } from "../tickets/ticketIndex.js";
import { MAX_TRIES, ticketKey, TOTAL_MIN, type QueueTicket } from "../tickets/ticketQueue.js";

/**
 * E948-S289 (the owner's desk chat, 7 Dec ~19:25Z: "is the phone request I made lost again?????? I asked about 20 min ago,
 * NOTHING?????"). The moment a request filed URGENT has its ticket row, a status card shows in his inbox's Urgent section:
 * the ticket, the worker on it, its stage and its last step, live, until the result card replaces it (a finished one was done at
 * 19:14Z and showed nothing for twenty minutes while its card waited on its quality check).
 *
 * Read from the ticket index (one record per ticket, every checkout): a row whose title is labelled URGENT, made in the
 * last few days, not closed. The web drops a status card the moment that row's own review card is in Urgent.
 */

export const URGENT_IN_WORK_DAYS = 3;

export type UrgentStage = "filed" | "in work" | "stuck" | "checking";

export interface UrgentInWork {
  repo: string;
  code: string;
  /** the plain ask: the title after its URGENT label, up to its first stop. */
  name: string;
  stage: UrgentStage;
  /** the stage in plain words for his card. */
  stageText: string;
  /** the run holding the row, when one holds it. */
  worker?: string;
  /** when the row was filed. */
  filedAt?: string;
  /**
   * E948-S148 (the owner, 8 Dec 16:01Z: "this is saying that I asked for these 20 hours ago ... since the latest request like
   * the request that triggered the work"): when THIS round was asked, his newest request on the ticket or its reopen. The
   * grey line's "asked" shows it; filedAt stays the ticket's first request.
   */
  askedAt?: string;
  /** the last step: the newest commit naming the row, with its time. */
  lastStep?: { text: string; at: string };
  /** the result's live link, once the row names one. */
  link?: string;
  /** the spine file holding the row (his reply on a late card lands there, L-45). */
  spine?: string;
  /** when its result is due in his inbox: filed + URGENT_DUE_MIN. */
  dueAt?: string;
  /**
   * the owner, 7 Dec ~20:05Z: "show in inbox completed within 30min AT MOST. If not done by then, add entry on inbox
   * explaining why the delay - a simple card saying we are working on it, it may be delayed, and I can respond to it."
   * Past dueAt with no result card in his inbox: the card says it is late and why, and takes his reply.
   */
  late?: { why: string };
  /** E948-S313: the persona holding it when no run does (its Owner cell, e.g. "Delivery manager"). */
  who?: string;
  /** E948-S294 (additive): the ticket queue's state, this step's deadline, the tries used, on the stuck list. */
  state?: QueueTicket["state"];
  deadlineAt?: string;
  attempts?: number;
  dead?: boolean;
}

/** a review card the gate holds back (its verdict), by `<repo>/<row>`. */
export type HeldCard = { reason: string; problems?: string[] };

/** an urgent request's result is in his inbox within this many minutes (the ticket queue's urgent total), or its card says why not. */
export const URGENT_DUE_MIN = TOTAL_MIN.urgent;

const CLOSED = /^(done|dropped|superseded|cancel+ed|closed|folded|moved|dismissed|parked|deferred|draft)\b/i;
const STAGE_TEXT: Record<UrgentStage, string> = {
  filed: "Filed, a worker starts it now",
  "in work": "A worker is on it",
  stuck: "Stuck, it waits on an answer",
  checking: "Done, its card is in its last check",
};

/** why a late urgent row is late, in plain words, from where it stands. */
export function lateWhy(stage: UrgentStage, t: Pick<Ticket, "next" | "status">, lastStep?: UrgentInWork["lastStep"], held?: HeldCard): string {
  const next = (t.next ?? "").replace(/\s+/g, " ").trim();
  const said = next && !/^(followups|dispatch|none)\b/i.test(next) ? ` ${next.length > 160 ? `${next.slice(0, 157).trimEnd()}…` : next}` : "";
  if (stage === "filed") return "No worker has started it yet. It starts on the next free worker.";
  if (stage === "stuck") return `It waits on an answer before it can go on.${said}`;
  if (stage === "checking" && held) {
    const what = held.problems?.length ? held.problems.join(", ") : held.reason;
    return `The result is made, but its card was held back before it reached you: ${what}. It went back to the team to fix.`;
  }
  if (stage === "checking") return "The result is made. Its card is still in its quality check before it reaches you.";
  // R2b: the worker's own reason (its brief asks for a `late: <why>` Next Action when even a first answer misses the due time)
  const own = /^late:\s*(.+)$/i.exec(next)?.[1]?.trim();
  if (own) return `The worker is still on it and needs more time: ${own.length > 160 ? `${own.slice(0, 157).trimEnd()}…` : own.replace(/[.\s]+$/, "")}.`;
  return `The worker is still on it and needs more time.${lastStep ? ` Last step: ${lastStep.text}.` : ""}`;
}

export function stageOfTicket(t: Pick<Ticket, "state" | "status" | "owner" | "lease_until">): UrgentStage | undefined {
  const s = (t.state || t.status || "").trim().toLowerCase();
  if (!s || CLOSED.test(s)) return undefined;
  if (/^review\b/.test(s)) return "checking";
  if (/^(blocked|stuck|failed|needs|waiting|held)\b/.test(s)) return "stuck";
  if (/^(active|in[ -]progress|doing|claimed|running|dispatched|monitoring)\b/.test(s) || /\blease until\b/i.test(t.owner ?? "")) return "in work";
  return "filed";
}

/** the plain ask of an URGENT title: the label cut, then up to its first stop (a colon, a sentence end, `Core:`). */
export function urgentName(title: string): string {
  const lead = /^\s*\**\s*urgent\b[^:]{0,20}:\s*/i.exec(title);
  const rest = lead ? title.slice(lead[0].length) : cutUrgentLead(title).title;
  const t0 = rest.replace(/^[\s,:;.-]*(today|now)\b[\s,:;.-]*/i, "");
  const t = (t0.charAt(0).toUpperCase() + t0.slice(1)).split(/ Core: |\. |: | — | \(/)[0].trim();
  return t.length > 110 ? `${t.slice(0, 107).trimEnd()}…` : t;
}

const RUN_ID = /\brun_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b|\brun_[0-9a-f]{8}\b/;

/**
 * E948-S295: the run working an open ticket (its Owner cell's run id), the one his comment from Urgent goes to. One read
 * the ticket table (E948-S294) takes over: its row's owner column.
 */
export function workerOfTicket(tickets: Pick<Ticket, "repo" | "id" | "owner">[], repo: string, code: string): string | undefined {
  const t = tickets.find((x) => x.repo === repo && x.id.toUpperCase() === code.toUpperCase());
  return RUN_ID.exec(t?.owner ?? "")?.[0];
}

/**
 * E948-S313 (the owner 9 Dec 11:11Z, vn_cc6048bd: "How difficult is it to understand that when I ask for something urgent,
 * whether it's in progress or finished, I want to see it in urgent?"): the one rule for "urgent" that his Urgent section
 * and his In progress section both read. The ticket queue's urgency (set from every copy: the row's title label, the card
 * file's `label: urgent`, his urgent words; never lowered while open), or the row's title label itself, so a ticket the
 * queue has not caught up on yet never shows as normal for a pass. A ticket is in exactly one of the two sections.
 */
export function isUrgentTicket(q: Pick<QueueTicket, "urgency" | "title">, t?: Pick<Ticket, "title"> | null): boolean {
  return q.urgency === "urgent" || rowLabelledUrgent(q.title ?? "") || (!!t?.title && rowLabelledUrgent(t.title));
}

/** the urgent rows not yet closed, newest first, from the ticket index's open tickets. */
export function urgentInWork(tickets: Ticket[], o: { now?: number; dueMin?: number; held?: (repo: string, code: string) => HeldCard | undefined; days?: number; world?: string; lastStep?: (t: Ticket) => UrgentInWork["lastStep"] } = {}): UrgentInWork[] {
  const since = new Date((o.now ?? Date.now()) - (o.days ?? URGENT_IN_WORK_DAYS) * 86_400_000).toISOString().slice(0, 16);
  const out: (UrgentInWork & { sort: string })[] = [];
  for (const t of tickets) {
    if (o.world && t.world !== o.world) continue;
    if (!t.title || !rowLabelledUrgent(t.title)) continue;
    if (!t.made || t.made.slice(0, 16) < since) continue;
    const stage = stageOfTicket(t);
    if (!stage) continue;
    // a row he snoozed waits where he put it
    const snooze = /snoozed until:?\s*(\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}Z?)?)/i.exec(t.status ?? "")?.[1];
    if (snooze && Date.parse(/T/.test(snooze) ? snooze.replace(/Z?$/, "Z") : `${snooze}T00:00Z`) > (o.now ?? Date.now())) continue;
    const worker = workerOfTicket([t], t.repo, t.id);
    const step = o.lastStep?.(t);
    const filed = Date.parse(/T/.test(t.made) ? t.made : `${t.made}T00:00Z`);
    const due = Number.isFinite(filed) ? filed + (o.dueMin ?? URGENT_DUE_MIN) * 60_000 : undefined;
    out.push({
      repo: t.repo,
      code: t.id,
      name: urgentName(t.title),
      stage,
      stageText: STAGE_TEXT[stage],
      ...(worker ? { worker } : {}),
      filedAt: t.made,
      ...(step ? { lastStep: step } : {}),
      ...(t.link && /^https?:\/\//.test(t.link) ? { link: t.link } : {}),
      ...(t.spine ? { spine: t.spine } : {}),
      ...(due ? { dueAt: new Date(due).toISOString() } : {}),
      ...(due && (o.now ?? Date.now()) > due ? { late: { why: lateWhy(stage, t, step, o.held?.(t.repo, t.id)) } } : {}),
      sort: t.made,
    });
  }
  return out.sort((a, b) => b.sort.localeCompare(a.sort)).map(({ sort: _s, ...x }) => x);
}

/** the newest commit in a checkout naming the row code (its subject and time): the row's last step. */
export function lastCommitStep(dir: string | undefined, code: string): UrgentInWork["lastStep"] {
  if (!dir) return undefined;
  const r = spawnSync("git", ["-C", dir, "log", "-1", "-E", `--grep=(^|[^A-Za-z0-9-])${code.replace(/[-]/g, "\\-")}([^0-9]|$)`, "--format=%cI%x09%s"], { encoding: "utf8", timeout: 4000 });
  const line = (r.stdout ?? "").trim();
  if (r.status !== 0 || !line) return undefined;
  const [at, ...rest] = line.split("\t");
  const text = rest
    .join("\t")
    .replace(new RegExp(`\\b${code}\\b:?\\s*`, "g"), "")
    .replace(/\(\s*\)/g, "")
    .trim();
  return text ? { text: text.length > 120 ? `${text.slice(0, 117).trimEnd()}…` : text, at: new Date(at).toISOString() } : undefined;
}

/**
 * E948-S294: the same status cards, built from the one ticket queue (tickets/ticketQueue.ts) instead of scanning titles: an
 * urgent, open ticket not yet in his inbox is one entry; it is late the moment its step missed its deadline, and says how
 * many tries were used and whether it is on the stuck list. `test` lets TEST tickets in (the canary's forced stall).
 */
export function urgentFromQueue(
  rows: QueueTicket[],
  o: { now?: number; tickets?: Map<string, Ticket>; held?: (repo: string, code: string) => HeldCard | undefined; lastStep?: (t: Ticket) => UrgentInWork["lastStep"]; test?: boolean; world?: string; urgency?: QueueTicket["urgency"] } = {},
): UrgentInWork[] {
  const now = o.now ?? Date.now();
  const out: UrgentInWork[] = [];
  for (const q of rows) {
    if (q.test && !o.test) continue;
    if (q.state !== "received" && q.state !== "working" && q.state !== "answer_ready") continue;
    const t = o.tickets?.get(q.id) ?? o.tickets?.get(ticketKey(q.repo, q.code));
    if ((isUrgentTicket(q, t) ? "urgent" : "normal") !== (o.urgency ?? "urgent")) continue;
    if (o.world && !q.test && t?.world && t.world !== o.world) continue;
    const snooze = /snoozed until:?\s*(\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}Z?)?)/i.exec(t?.status ?? "")?.[1];
    if (snooze && Date.parse(/T/.test(snooze) ? snooze.replace(/Z?$/, "Z") : `${snooze}T00:00Z`) > now) continue;
    const stage: UrgentStage = q.state === "received" ? "filed" : q.state === "answer_ready" ? "checking" : t && stageOfTicket(t) === "stuck" ? "stuck" : "in work";
    const worker = RUN_ID.exec(q.owner)?.[0] ?? RUN_ID.exec(t?.owner ?? "")?.[0];
    const who = worker ? undefined : ownerWord(q.owner || t?.owner || undefined);
    const step = t ? o.lastStep?.(t) : undefined;
    const dead = !!q.deadAt;
    const late = !!q.staleSince || dead || (!!q.deadlineAt && now > Date.parse(q.deadlineAt));
    const why = late
      ? `${lateWhy(stage, { next: t?.next ?? null, status: t?.status ?? null }, step, o.held?.(t?.repo ?? q.repo, q.code))}${q.attempts > 0 ? ` Tried again ${Math.min(q.attempts, MAX_TRIES)} of ${MAX_TRIES}.` : ""}${dead ? " It is on the stuck list; the team was woken." : ""}`
      : "";
    out.push({
      repo: t?.repo ?? q.repo,
      code: q.code,
      // E948-S309: a later round is named by his newest request on the ticket, not the first round's title
      name: q.roundName ?? urgentName(q.title),
      stage,
      stageText: STAGE_TEXT[stage],
      ...(worker ? { worker } : who ? { who } : {}),
      filedAt: q.filedAt,
      askedAt: q.roundAt ?? q.filedAt,
      ...(step ? { lastStep: step } : {}),
      ...(t?.link && /^https?:\/\//.test(t.link) ? { link: t.link } : {}),
      ...(q.spine ? { spine: q.spine } : t?.spine ? { spine: t.spine } : {}),
      dueAt: q.dueAt,
      ...(late ? { late: { why } } : {}),
      state: q.state,
      ...(q.deadlineAt ? { deadlineAt: q.deadlineAt } : {}),
      attempts: q.attempts,
      dead,
    });
  }
  return out.sort((a, b) => (b.askedAt ?? "").localeCompare(a.askedAt ?? ""));
}

/** a plain owner word (a persona's name) from an Owner cell, never a run id, a date or "unassigned". */
function ownerWord(owner?: string): string | undefined {
  const w = (owner ?? "").split(/\s+[—-]\s+/)[0].trim();
  if (!w || RUN_ID.test(w) || /^(unassigned|none|—|-)$/i.test(w) || w.length > 40) return undefined;
  return w;
}

/** a ticket's plain name: its "One-off:" or "URGENT:" label cut, then up to its first stop (urgentName). */
export function workName(title: string): string {
  return urgentName(title.replace(/^\s*one-off\b[^:]{0,24}:\s*/i, ""));
}

/**
 * E948-S313 (the owner's voice note vn_9d46f507, 8 Dec 23:49Z: "a section in the inbox which shows all the things that are
 * cooking. It's not waiting on me ... if it's a ticket that is marked urgent, then those show in the urgent section, but
 * otherwise, they're in this in progress"). Every ticket in work that is NOT urgent, one entry each, for his inbox's In
 * progress section: the ticket queue's open normal tickets (received, working, answer_ready), then every other ticket a
 * worker holds a live claim on (the ticket index's lease). Urgent ones stay in Urgent (urgentFromQueue).
 */
export function inProgressFrom(
  rows: QueueTicket[],
  open: Ticket[],
  o: { now?: number; held?: (repo: string, code: string) => HeldCard | undefined; lastStep?: (t: Ticket) => UrgentInWork["lastStep"]; test?: boolean; world?: string } = {},
): UrgentInWork[] {
  const now = o.now ?? Date.now();
  const tickets = new Map(open.map((t) => [ticketKey(t.repo, t.id), t]));
  const urgentKeys = new Set(rows.filter((q) => isUrgentTicket(q, tickets.get(ticketKey(q.repo, q.code)))).map((q) => ticketKey(q.repo, q.code)));
  const byKey = new Map(rows.map((q) => [ticketKey(q.repo, q.code), q]));
  const out = urgentFromQueue(rows, { ...o, now, tickets, urgency: "normal" }).map(({ late: _l, dueAt: _d, ...x }) => {
    const q = byKey.get(ticketKey(x.repo, x.code));
    return { ...x, name: q?.roundName ?? workName(q?.title ?? x.name) } as UrgentInWork;
  });
  const have = new Set([...out.map((r) => ticketKey(r.repo, r.code)), ...rows.map((q) => ticketKey(q.repo, q.code))]);
  for (const t of open) {
    const key = ticketKey(t.repo, t.id);
    if (have.has(key) || urgentKeys.has(key)) continue;
    if (o.world && t.world && t.world !== o.world) continue;
    const lease = t.lease_until ? Date.parse(/Z$/.test(t.lease_until) ? t.lease_until : `${t.lease_until}Z`) : NaN;
    if (!(lease > now)) continue;
    const worker = workerOfTicket([t], t.repo, t.id);
    if (!worker) continue;
    // an URGENT-labelled row belongs to Urgent, never here
    if (t.title && rowLabelledUrgent(t.title)) continue;
    const stage = stageOfTicket(t) ?? "in work";
    const step = o.lastStep?.(t);
    out.push({
      repo: t.repo,
      code: t.id,
      name: workName(t.title ?? t.id),
      stage,
      stageText: STAGE_TEXT[stage],
      worker,
      ...(t.made ? { filedAt: t.made } : {}),
      ...(t.made ? { askedAt: t.made } : {}),
      ...(step ? { lastStep: step } : {}),
      ...(t.link && /^https?:\/\//.test(t.link) ? { link: t.link } : {}),
      ...(t.spine ? { spine: t.spine } : {}),
    });
    have.add(key);
  }
  return out.sort((a, b) => (b.askedAt ?? "").localeCompare(a.askedAt ?? ""));
}
