import type { Milestone, Store } from "../store.js";
import type { WorkerLaunchInput } from "../cycle/workerLaunch.js";
import { isDm } from "../inbox/waiting.js";
import { homeRepo, ownerName } from "../identity.js";
import { TEST_REPO, TEST_ROW } from "./rows.js";
import { rowLabelledUrgent } from "./ready.js";
import { TOTAL_MIN } from "../tickets/ticketQueue.js";
import { CARD_FIX_KEY } from "./startHold.js";

/**
 * (the owner, 6 Dec, on the card that asked whether 30 minutes was right): "If I ask for something, it should
 * be queued right away. Don't know what the 30min is about?"
 *
 * The moment a ready row carrying his request appears (his Add on the console, the desk placing his words, his card
 * press sending a card back or starting its follow-ups), the console itself hands one worker run for that row to its
 * one work queue (cycle.launchPickup → launchWorker), in any world, whatever the world's Delivery Manager state: the
 * run hangs under that world's Delivery Manager (on or off), else its first assignment, else the home world's.
 *
 * Never two workers for one row: launchWorker answers the run already queued or running for the same row in the same
 * goal, and the worker's claim (spines.py --claim, exit 3) refuses a second one a manager started some other way.
 * A failure here falls back to the old path (the Delivery Manager wake); the ticket index's timer is the net under both.
 */

export type QueueWhy = "added" | "placed" | "relaunched" | "followup" | "retry";

export interface QueueRow {
  ref: string;
  title: string;
  /** the spine file, repo-relative. */
  path: string;
  /** the repo (owner/name or name). */
  repo: string;
  why: QueueWhy;
  /** his words, when the press or Add carried them. */
  words?: string;
  /** the commit that wrote the row (keys the run: a repeat of the same write answers the same run). */
  sha?: string;
  iteration?: number;
  /** his urgent request (the ticket queue's urgency); read from the title and his words when absent. */
  urgent?: boolean;
  /** when its card is due in his inbox (the ticket queue's due time); his request's minute plus the urgent total when absent. */
  dueBy?: string;
  /** the ticket queue's retry of a card the review gate held: its row is in review, and this is the one worker start a review row takes . */
  cardFix?: boolean;
}

export type Queued = { runId: string; replayed: boolean; assignmentId: string } | { error: string };

export interface QueueDeps {
  store: Pick<Store, "listAssignments" | "listPersonas" | "listMilestones">;
  /** cycle.launchPickup: one worker run for the assignment into the work queue. */
  launch?: (assignmentId: string, i: WorkerLaunchInput) => Promise<{ run: { id: string }; replayed: boolean }>;
  now?: () => Date;
  /** the row's spine text (repo, repo-relative path), to read its epic's `Status:` line; absent = not read. */
  spineText?: (repo: string, path: string) => string | undefined;
}

/**
 * The owner, 15 Dec: "put everything else on pause". A paused goal (its milestone
 * switched to paused) or a paused epic (`Status: paused` or `deferred` in its Current State) gets no automatic retry worker; his own
 * Add, press or follow-up still queues one (his newer word). The reason, or undefined when it may run.
 */
export function pausedFor(d: Pick<QueueDeps, "store" | "spineText">, m: Pick<Milestone, "id">, r: Pick<QueueRow, "repo" | "path">): string | undefined {
  const goal = m.id ? d.store.listMilestones({ includeSettled: false }).find((x) => x.id === m.id) : undefined;
  if (goal?.paused) return "its goal is paused";
  const text = r.path ? d.spineText?.(r.repo, r.path) : undefined;
  if (text && /^Status:\s*(?:paused|deferred)\b/im.test(text)) return "its epic is paused";
  return undefined;
}

/** a TEST row (a test repo, a T9xx row or a TEST title): queued like his, with a brief that only proves the queue. */
export const isTestRow = (r: Pick<QueueRow, "repo" | "ref" | "title">) =>
  TEST_REPO.test(r.repo.split("/").pop() ?? "") || TEST_ROW.test(r.ref) || /^TEST\b/i.test(r.title.trim());

/** the hourly urgent canary's TEST row (scripts/urgent_canary.py files it): its worker runs the canary's worker part. */
export const isCanaryRow = (r: Pick<QueueRow, "repo" | "ref" | "title">) => isTestRow(r) && /\bTEST canary\b/.test(r.title);

const repoName = (x: string) => {
  const n = x.split("/").pop() ?? x;
  return n === "epic-team" ? homeRepo() : n;
};
/** the same repo, by name (the code repo answers to both its names). */
export const sameRepo = (a: string, b: string) => repoName(a) === repoName(b);

/** the assignment the worker hangs under: the goal's Delivery Manager (switched on or off), else its first assignment, else the home world's Delivery Manager. */
export function queueAssignment(store: QueueDeps["store"], m: Pick<Milestone, "id">): string | undefined {
  const personas = new Map(store.listPersonas().map((p) => [p.id, p]));
  const dmOf = (id: string) => {
    const as = store.listAssignments({ milestoneId: id });
    return (as.find((a) => a.enabled && isDm(personas.get(a.personaId)?.name)) ?? as.find((a) => isDm(personas.get(a.personaId)?.name)) ?? as[0])?.id;
  };
  const own = m.id ? dmOf(m.id) : undefined;
  if (own) return own;
  const home = store.listMilestones({ includeSettled: false }).filter((x) => sameRepo(x.repo, homeRepo()));
  const root = home.find((x) => /(^|\/)root\.md$/.test(x.path ?? "")) ?? home[0];
  return root ? dmOf(root.id) : undefined;
}

/** the worker's brief (the console adds the ticket context, his newest words, the worker rules and the report protocol). */
/**
 * R2b (the owner's key result, 7 Dec: "show in inbox completed within 30min AT MOST. It not done by then, add
 * enyty on inbox explaining why the delay"): of his urgent requests in the queue's days, every late one had its worker
 * start within 3 minutes and then build for 37 to 113 minutes, because its brief never said it was urgent or when its card
 * was due. An urgent row's brief now says both, and to put the first finished answer he can open in his inbox by then.
 */
export function urgentLine(r: QueueRow, owner: string = ownerName(), now: Date = new Date()): string {
  if (!(r.urgent ?? rowLabelledUrgent(r.title, r.words ?? ""))) return "";
  const due = r.dueBy && Number.isFinite(Date.parse(r.dueBy)) ? new Date(r.dueBy) : new Date(now.getTime() + TOTAL_MIN.urgent * 60_000);
  const at = due.toISOString().slice(11, 16);
  const late = due.getTime() <= now.getTime();
  return (
    (late
      ? `URGENT: ${owner} asked for this as urgent. Its card was due in his inbox at ${at}Z and is late now. `
      : `URGENT: ${owner} asked for this as urgent. Its card is due in his inbox by ${at}Z, at most 30 minutes after he asked. `) +
    `Put the first finished answer he can open (what you found or fixed so far, live) on its card ${late ? "first, before anything else" : "by then"}, and carry what is left as its follow-up on that card; never hold it back for the whole build. ` +
    // an urgent worker that found another row already held the fix set a dated wait, and its card came 66 minutes late
    `If another row or worker already holds the fix, never wait on it: put what you found on this card now and name that row as its follow-up. ` +
    `If even a first answer cannot reach him ${late ? "within 10 minutes" : `by ${at}Z`}, write the row's Next Action as \`late: <why, in one plain line>\` now: his Urgent card shows that reason.`
  );
}

export function queueBrief(r: QueueRow, owner: string = ownerName(), now: Date = new Date()): string {
  const repo = r.repo.split("/").pop()!;
  // (the owner, 7 Dec: "HOW WE FIX FOR EVER?"): the hourly urgent canary's TEST row walks the whole path, so its
  // worker does a worker's part for real (page, save, card, review) through one command, and nothing else
  if (isCanaryRow(r))
    return [
      `You are a Ticket worker on the TEST row ${r.ref} in ${r.repo}, spine ${r.path}. Your console run id is <child run id>.`,
      "This row is the hourly urgent canary: a made-up urgent request that walks the whole path to the inbox. Do exactly this and nothing else:",
      `1. Run \`python3 ~/github/${homeRepo()}/scripts/urgent_canary.py work ${r.ref} --run <child run id>\`.`,
      `2. PATCH your run with outcome "progressed" and summary "${r.ref} TEST canary: " plus the command's last line (outcome "failed" if it exited non-zero), then stop. Never edit any repo yourself.`,
    ].join("\n");
  if (isTestRow(r))
    return [
      `You are a Ticket worker on the TEST row ${r.ref} in ${r.repo}, spine ${r.path}. Your console run id is <child run id>.`,
      "This row only proves that the console queues a worker the moment a ready row is added. There is nothing to build.",
      `PATCH your run now with outcome "idle" and summary "${r.ref} TEST row: queue proof, nothing to build", then stop. Never edit the repo.`,
    ].join("\n");
  const how: Record<QueueWhy, string> = {
    added: `${owner} asked for this and the console added it as a ready row. The console queued you the moment it was added, so nobody has to wake a manager first.`,
    placed: `${owner}'s words were placed on this row and it is ready again on his ask. The console queued you the moment it was placed.`,
    relaunched: `${owner} sent this card back${r.iteration ? ` (iteration ${r.iteration})` : ""}. The console queued you the moment he pressed.`,
    followup: `${owner} closed a card and started this row as its follow-up. The console queued you the moment he pressed.`,
    // the ticket queue's deadline retry is no press of his; saying so sent workers to redo answers already acted on
    retry: `The console's ticket queue started you because this ticket missed its step deadline with no worker on it. This is no new press of ${owner}'s: his words below may already be acted on, so read the row's status and his notes first and do only what is still open.`,
  };
  return [
    `You are a Ticket worker on row ${r.ref} in ${r.repo}, spine ${r.path}. Bound epic: ${r.path}. Your console run id is <child run id>.`,
    how[r.why],
    urgentLine(r, owner, now),
    r.words ? `His words: "${r.words.replace(/\s+/g, " ").trim().slice(0, 1500)}"` : "",
    `Before you plan, read the row, every note he left on it (\`python3 ~/github/${homeRepo()}/scripts/card_notes.py words ${r.ref} --repo ${repo}=<your checkout>\`) and its card docs/cards/${r.ref}.md when there is one. His newest word wins.`,
    "Claim the row first; if someone else holds it, stop and say who in your run summary.",
    `Done = live where ${owner} uses it, then the row back to \`review\` with its card and the live link, so it returns to his inbox. Never close, fold or park a row he sent back yourself.`,
  ]
    .filter(Boolean)
    .join("\n");
}

const minute = (d: Date) => d.toISOString().replace(/[^0-9]/g, "").slice(0, 12);

/** the goal a row's spine belongs to: the one whose spine it is, else the repo's root goal, else its first. */
export function goalOf(store: QueueDeps["store"], repo: string, spine: string): Pick<Milestone, "id"> | undefined {
  const mine = store.listMilestones({ includeSettled: false }).filter((x) => sameRepo(x.repo, repo));
  return mine.find((x) => x.path === spine) ?? mine.find((x) => /(^|\/)root\.md$/.test(x.path ?? "")) ?? mine[0];
}

/** queue one worker for the row now. undefined = the cycle is off here (nothing to queue with). */
export async function queueNow(d: QueueDeps, m: Pick<Milestone, "id">, r: QueueRow): Promise<Queued | undefined> {
  if (!d.launch) return undefined;
  const held = r.why === "retry" ? pausedFor(d, m, r) : undefined;
  if (held) return { error: `paused: ${r.ref} waits, ${held}` };
  const assignmentId = queueAssignment(d.store, m);
  if (!assignmentId) return { error: `no assignment on this goal or the home world to hang ${r.ref}'s worker under` };
  const key = `${r.ref}${r.cardFix ? CARD_FIX_KEY : "-now-"}${(r.sha ?? "").slice(0, 12) || minute(d.now?.() ?? new Date())}`.slice(0, 120);
  try {
    const { run, replayed } = await d.launch(assignmentId, { ticket: r.ref, title: r.title.slice(0, 200), brief: queueBrief(r), clientRequestId: key });
    return { runId: run.id, replayed, assignmentId };
  } catch (e) {
    return { error: ((e as Error)?.message ?? String(e)).slice(0, 300) };
  }
}

/** the line a Delivery Manager wake reads when the console already queued the rows: leave them. */
export const queuedLine = (refs: { ref: string; runId: string }[]) =>
  refs.length ? ` The console already queued a worker for ${refs.map((x) => `${x.ref} (run ${x.runId})`).join(", ")}: leave ${refs.length === 1 ? "it" : "them"}, never dispatch a second worker.` : "";
