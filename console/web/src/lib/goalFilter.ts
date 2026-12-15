import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { OwnerPriority } from "@/api/inbox-types";
import type { ScorecardNode, ScorecardsBody } from "@/api/pursuit-types";
import { useSharedQuery } from "@/lib/data";
import { GOAL_SETS_LITE_KEY, listGoalSetsLite } from "@/lib/goalSetsRead";
import { isUrgentReview, saysBroken } from "@/lib/cardKind";

/**
 * (the owner 26 Nov 00:02Z, vn_b5b6f567: "whatever ... has a pill, is contributing to a pill count, I would like
 * to extract ... what goal is it about ... labels that I can click on to deselect or select so that I can ... filter my
 * inbox by goal, but only of the goals that exist in the inbox. So this filter is dynamic"): every inbox card belongs to
 * one goal, his objective, and only the goals he turns on stay in every inbox section and every pill until he shows all again.
 *
 * A card's goal, the first that holds:
 *   1. the objective the server says it moves (`ownerPriority.objective`, his order)
 *   2. a review card: the objective whose spines hold the card's spine (`goalKey`)
 *   3. the objective that owns the card's milestone alone (a milestone several objectives share says nothing)
 *   4. Other
 */
export const OTHER_GOAL = "Other";
export type Goal = { name: string; rank: number };
export type GoalInput = {
  milestoneId?: string | null;
  goalKey?: string;
  ownerPriority?: OwnerPriority | null;
  /** when the card reached his inbox (the time filter): a review card's `inboxSince` or `createdAt`, an ask's `since`. */
  inboxSince?: string | null;
  createdAt?: string | null;
  since?: string | null;
  /** its title, so a broken service is told apart (it always shows, whatever the time filter). */
  title?: string;
  face?: { title?: string | null } | null;
};

const LAST = Number.MAX_SAFE_INTEGER;

type GoalIndex = { bySpine: Map<string, Goal>; byMilestone: Map<string, Goal> };

/** his objectives (top-level pursuits), in his order, indexed by their spines and their own milestones. */
export function goalIndex(nodes: readonly ScorecardNode[] | undefined): GoalIndex {
  const bySpine = new Map<string, Goal>();
  const byMilestone = new Map<string, Goal>();
  const pursuits = (nodes ?? [])
    .filter((n) => n.kind === "pursuit" && !n.parked)
    .map((n, i) => ({ n, goal: { name: n.name, rank: n.rank != null ? n.rank - 1 : 1000 + i } }))
    .sort((a, b) => a.goal.rank - b.goal.rank);
  for (const { n, goal } of pursuits) {
    for (const s of n.spines ?? []) if (!bySpine.has(s)) bySpine.set(s, goal);
    if (n.milestoneId && !n.milestoneShared && !byMilestone.has(n.milestoneId)) byMilestone.set(n.milestoneId, goal);
  }
  return { bySpine, byMilestone };
}

export function goalOf(i: GoalInput, idx: GoalIndex): Goal {
  const o = i.ownerPriority?.objective;
  if (o?.name) return { name: o.name, rank: o.n };
  return (i.goalKey && idx.bySpine.get(i.goalKey)) || (i.milestoneId && idx.byMilestone.get(i.milestoneId)) || { name: OTHER_GOAL, rank: LAST };
}

/** the goals of these cards, each with how many cards it holds, in his order (Other last). */
export function goalsOf(items: readonly GoalInput[], idx: GoalIndex): (Goal & { count: number })[] {
  const by = new Map<string, Goal & { count: number }>();
  for (const i of items) {
    const g = goalOf(i, idx);
    const had = by.get(g.name);
    if (had) {
      had.count++;
      had.rank = Math.min(had.rank, g.rank);
    } else by.set(g.name, { ...g, count: 1 });
  }
  return [...by.values()].sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
}

/**
 * (the owner 15 Dec: "the labels are too long ... if more than one objective on same project, we show both"): a label shows only the word before the objective's colon
 * ("Home", "Health"); when two shown objectives share that word, both keep their whole name so they stay
 * apart. The label is only what is drawn: the filter still keys on the whole name.
 */
export function goalLabels(names: readonly string[]): Map<string, string> {
  const head = (n: string) => {
    const i = n.indexOf(":");
    return i > 0 ? n.slice(0, i).trim() : n;
  };
  const seen = new Map<string, number>();
  for (const n of names) seen.set(head(n), (seen.get(head(n)) ?? 0) + 1);
  return new Map(names.map((n) => [n, (seen.get(head(n)) ?? 0) > 1 ? n : head(n)]));
}

/**
 * (the owner 26 Nov, chat with a screenshot): every goal is on at first; the first tap on a goal shows only that goal;
 * each further tap turns one more goal on or off; Show all puts every goal back. `null` is every goal on, else the goals
 * he turned on, by name, for this visit to the Inbox only (never stored: a card is never lost to an old filter).
 */
let only: ReadonlySet<string> | null = null;
const listeners = new Set<() => void>();
const set = (next: ReadonlySet<string> | null) => {
  only = next && next.size ? next : null;
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** a tap on a goal label: with every goal on it shows that goal alone, then it turns that goal on or off. */
export function tapGoal(name: string) {
  if (!only) return set(new Set([name]));
  const next = new Set(only);
  if (next.has(name)) next.delete(name);
  else next.add(name);
  set(next);
}
/** drop goals that left the inbox from the ones turned on (none left: every goal is on again). */
export function keepGoals(have: ReadonlySet<string>) {
  if (only && [...only].some((g) => !have.has(g))) set(new Set([...only].filter((g) => have.has(g))));
}
export const showAllGoals = () => void (only && set(null));
export const useShownGoals = (): ReadonlySet<string> | null => useSyncExternalStore(subscribe, () => only, () => only);

/**
 * (the owner 6 Dec 11:26Z, vn_0c14d1ed: "make the inbox, like, show only the last four hours ... Just like we
 * have a filter ... you can choose the topic. Can we choose, like, in the last two hours"): a time window beside the goal
 * labels. `null` shows every card; 2 or 4 shows only the cards that reached the inbox in that many hours. A card about a
 * broken service always shows ("How can it be more urgent? It's broken"), and so does a card with no time (never lost).
 * For this visit to the Inbox only, like the goals.
 */
export const WINDOWS = [2, 4] as const;
export type Window = (typeof WINDOWS)[number];
let within: Window | null = null;
const setWithin = (next: Window | null) => {
  within = next;
  for (const l of listeners) l();
};
/** a tap on a time label: it turns that window on, or off when it is on already. */
export const tapWindow = (h: Window) => setWithin(within === h ? null : h);
export const showAllTimes = () => void (within && setWithin(null));
export const useWindow = (): Window | null => useSyncExternalStore(subscribe, () => within, () => within);

export const isBrokenService = (i: GoalInput) => saysBroken(i.face?.title ?? i.title);

/** when the card reached the inbox (ms), or undefined. */
export function cardTime(i: GoalInput): number | undefined {
  const t = Date.parse(i.inboxSince ?? i.since ?? i.createdAt ?? "");
  return Number.isFinite(t) ? t : undefined;
}
/**
 * does this card fall in the window: no window, a broken service, an urgent card, no time known, or it came in the last `h`
 * hours. E948-S313 (the owner 9 Dec 11:11Z, vn_cc6048bd: "Right now there is not even an urgent section when I filter by
 * the last two hours"): whatever sits in Urgent shows under every time window, so Urgent never hides under a filter.
 */
export function inWindow(i: GoalInput, h: Window | null, now = Date.now()): boolean {
  if (!h || isBrokenService(i) || isUrgentReview(i as Parameters<typeof isUrgentReview>[0])) return true;
  const t = cardTime(i);
  return t === undefined || t >= now - h * 3_600_000;
}

/** the same lite goal sets fetch the menu reads. */
export function useGoalIndex(): GoalIndex {
  const { data } = useSharedQuery<ScorecardsBody>(GOAL_SETS_LITE_KEY, listGoalSetsLite, { tag: "inbox" });
  const nodes = data?.nodes;
  return useMemo(() => goalIndex(nodes), [nodes]);
}

/** does this card show: its goal is on (every goal, or one he turned on) and it falls in the time window. Every pill and section reads it. */
export function useGoalShown(): (i: GoalInput) => boolean {
  const on = useShownGoals();
  const h = useWindow();
  const idx = useGoalIndex();
  return useCallback((i: GoalInput) => (!on || on.has(goalOf(i, idx).name)) && inWindow(i, h), [on, h, idx]);
}
