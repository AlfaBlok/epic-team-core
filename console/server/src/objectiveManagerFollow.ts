import { isDeliveryManager, isObjectiveManager } from "./inbox/asks.js";
import type { Cadence } from "./schemas.js";

/**
 * The objective manager follows the owner's switch on its objective (R21, blueprint step 8).
 * The owner's choice, 15 Dec: "Yes: keep it, on whenever you switch an objective on".
 *
 *   his Delivery Manager switch on an objective ─┐                    ┌─ on:  its Objective manager on (made if none)
 *   his On/Off switch on the objective ──────────┴─▶ followPlan() ────┴─ off: its Objective manager off
 *
 * Only a change of his switch moves it: the manager's own switch stays his to press, and nothing is re-synced on a timer.
 * Off from a Delivery Manager switch only when no other Delivery Manager of that objective is still on.
 */

type A = { id: string; personaId: string; milestoneId: string; enabled: boolean; objective?: string | null; cadence?: Cadence };
type P = { id: string; name: string };

export type FollowStep =
  | { kind: "enable" | "disable"; id: string }
  | { kind: "create"; personaId: string; milestoneId: string; cadence: Cadence; objective: string };

/** the daily slots the objective managers already take (07:00 to 07:57, three minutes apart, as they were first set). */
export function freeSlot(taken: string[]): string {
  for (let m = 0; m < 60; m += 3) {
    const t = `07:${String(m).padStart(2, "0")}`;
    if (!taken.includes(t)) return t;
  }
  return "07:59";
}

/**
 * What one switch of his means for the objective's manager. `on`: the objective was switched on; `from`: the
 * Delivery Manager assignment he switched (omitted for his On/Off switch on the objective itself).
 */
export function followPlan(objective: string, on: boolean, assignments: A[], personas: P[], from?: A): FollowStep | null {
  if (!objective) return null;
  const name = new Map(personas.map((p) => [p.id, p.name]));
  const om = personas.find((p) => isObjectiveManager(p.name));
  if (!om) return null;
  const mine = assignments.filter((a) => a.objective === objective && isObjectiveManager(name.get(a.personaId)));
  if (!on) {
    const dmStillOn = !!from && assignments.some((a) => a.id !== from.id && a.enabled && a.objective === objective && isDeliveryManager(name.get(a.personaId)));
    const live = mine.find((a) => a.enabled);
    return dmStillOn || !live ? null : { kind: "disable", id: live.id };
  }
  if (mine.some((a) => a.enabled)) return null;
  if (mine.length) return { kind: "enable", id: mine[0].id };
  // none yet: made on the milestone of the Delivery Manager he switched, else of any Delivery Manager of the objective
  const dm = from ?? assignments.find((a) => a.objective === objective && isDeliveryManager(name.get(a.personaId)));
  if (!dm) return null;
  const taken = assignments
    .filter((a) => isObjectiveManager(name.get(a.personaId)) && a.cadence?.type === "fixed_time")
    .map((a) => (a.cadence as { timeOfDay: string }).timeOfDay);
  return { kind: "create", personaId: om.id, milestoneId: dm.milestoneId, objective, cadence: { type: "fixed_time", timeOfDay: freeSlot(taken), weekdays: [0, 1, 2, 3, 4, 5, 6] } };
}
