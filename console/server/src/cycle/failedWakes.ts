import { parseAsks } from "../inbox/asks.js";
import { sameText } from "../inbox/spineWrite.js";
import type { Run } from "../store.js";
import { SKIP_PREFIX } from "./skipUnchanged.js";

/**
 * A persona whose home thread broke once failed 23 wakes in a row, 10 h, and nobody heard:
 * this many failed wakes in a row of one persona on one milestone raise one inbox card (a console-written ask in the
 * milestone's spine; raiseAsk never asks the same question twice while it is open). The next wake that works takes it out.
 */
export const FAILED_WAKES_IN_A_ROW = 3;

/** a wake that tried to run: top level, ended, not a gated skip, not deferred or stopped. */
const tried = (r: Run) =>
  r.kind === "wake" && !r.parentRunId && !!r.endedAt && r.outcome !== "deferred" && r.outcome !== "stopped" && r.outcome !== "running" && !r.summary.startsWith(SKIP_PREFIX);

/**
 * `runs` newest first (store.listRuns). "failed": the newest `n` tried wakes all failed; "ok": the newest tried wake worked;
 * undefined: neither (fewer than `n` failures so far).
 */
export function wakeStreak(runs: Run[], n = FAILED_WAKES_IN_A_ROW): { state: "failed"; runs: Run[]; fresh: boolean } | { state: "ok" } | undefined {
  const t = runs.filter(tried);
  if (!t.length) return undefined;
  if (t[0].outcome !== "failed") return { state: "ok" };
  const head = t.slice(0, n);
  // fresh: this wake is the streak's n-th failure exactly (the one before it worked, or there was none), so the alarm
  // below goes once per streak however long it lasts.
  return head.length === n && head.every((r) => r.outcome === "failed") ? { state: "failed", runs: head, fresh: t[n]?.outcome !== "failed" } : undefined;
}

/**
 * The inbox card alone once let a whole afternoon of failed wakes go unheard, so the streak's n-th failure also sends the
 * owner one alarm at once (the notifier's alert path, outside the daily alarm cap): within the hour of the third failed
 * wake, never again for the same streak.
 */
export const FAILED_WAKES_ALERT_KIND = "failed-wakes";
export function failedWakesAlert(persona: string, milestone: string, runs: Run[], link: string): string {
  const err = (runs[0].summary || "no reason recorded").replace(/\s+/g, " ").slice(0, 200);
  return `${milestone}: the ${persona} failed its last ${runs.length} wakes in a row (since ${runs[runs.length - 1].startedAt.slice(0, 16)}Z). Newest error: ${err}\nThe team is on it; your inbox card asks whether to keep it waking: ${link}`;
}

/**
 * The whole fleet: when the newest `n` tried wakes of every persona all failed, nothing can answer the owner, however
 * slowly each persona wakes (one that wakes every two hours needs six to make its own streak of three). One alarm per
 * fleet streak, at its n-th failure: within minutes when every start fails, never again until a wake works.
 */
export const FLEET_FAILED_WAKES = 5;
export function fleetStreak(runs: Run[], n = FLEET_FAILED_WAKES): { runs: Run[]; personas: number } | undefined {
  const t = runs.filter(tried);
  const head = t.slice(0, n);
  if (head.length < n || !head.every((r) => r.outcome === "failed") || t[n]?.outcome === "failed") return undefined;
  return { runs: head, personas: new Set(head.map((r) => r.assignmentId)).size };
}
export function fleetAlert(streak: { runs: Run[]; personas: number }, link: string): string {
  const { runs } = streak;
  const err = (runs[0].summary || "no reason recorded").replace(/\s+/g, " ").slice(0, 200);
  return `No agent can start: the last ${runs.length} wakes, of ${streak.personas} personas, all failed (since ${runs[runs.length - 1].startedAt.slice(0, 16)}Z). Your messages wait until it is fixed. Newest error: ${err}\nThe team is on it: ${link}`;
}

/** the card's question: stable per persona and milestone, so it is asked once while open. */
export const failedWakesQuestion = (persona: string, milestone: string, n = FAILED_WAKES_IN_A_ROW) =>
  `You decide: keep waking the ${persona} of ${milestone}, which failed its last ${n} wakes in a row, or switch it off until it is fixed?`;

/** what the team does, with the newest error and when the streak started. */
export function failedWakesAction(runs: Run[]): string {
  const last = runs[0];
  const err = (last.summary || "no reason recorded").replace(/\s+/g, " ").slice(0, 240);
  return `keep it waking: the console already moves a home thread that cannot start a turn to a new one; the team finds the cause of: ${err} (first failure ${runs[runs.length - 1].startedAt.slice(0, 16)}Z)`;
}

/** the code of the open card for this question in `spineText`, if any. */
export function openFailedWakesAsk(spineText: string, question: string): string | undefined {
  return parseAsks(spineText).find((x) => x.state === "open" && sameText(x.question) === sameText(question))?.code ?? undefined;
}
