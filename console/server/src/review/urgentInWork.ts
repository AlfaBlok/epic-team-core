import { spawnSync } from "node:child_process";
import { cutUrgentLead, rowLabelledUrgent } from "./ready.js";
import type { Ticket } from "../tickets/ticketIndex.js";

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
}

/** a review card the gate holds back (its verdict), by `<repo>/<row>`. */
export type HeldCard = { reason: string; problems?: string[] };

/** an urgent request's result is in his inbox within this many minutes, or its card says why not. */
export const URGENT_DUE_MIN = 30;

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
    const worker = RUN_ID.exec(t.owner ?? "")?.[0];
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
