import { objectiveIn, SETUP_OBJECTIVES_MAX, type ClinicObjective } from "./clinicSetup.js";

/**
 * The one way a call adds a clinic's objective. The Catalan intake call (clinicIntake.ts) and the Spanish set-up
 * call (clinicDemo.ts) each wrote their own add_objective (the engine blueprint, slide 14: "own, written twice"); both now
 * call this, so an objective said on either lands the same: its words cleaned once (objectiveIn), its place chosen once
 * (a number he gave replaces that one, else the next), at most SETUP_OBJECTIVES_MAX.
 *
 *   add_objective {goal, measure?, target?, number?} ──▶ placeObjective(have, args)
 *        ├─ no goal said         ──▶ { missing }     the call asks for it
 *        ├─ the list is full     ──▶ { full }        the call reads them back
 *        └─ { n, objective }     ──▶ the caller keeps it at place n (a draft list or the set-up table)
 */
export type PlacedObjective = { n: number; objective: ClinicObjective } | { missing: true } | { full: true };

export function placeObjective(have: number, args: Record<string, unknown>, max = SETUP_OBJECTIVES_MAX): PlacedObjective {
  const objective = objectiveIn(args);
  if (!objective) return { missing: true };
  const asked = Number(String(args.number ?? "").replace(/\D/g, ""));
  const n = asked >= 1 && asked <= have ? asked : have + 1;
  if (n > max) return { full: true };
  return { n, objective };
}
