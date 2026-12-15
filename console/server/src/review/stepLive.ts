import fs from "node:fs";
import path from "node:path";

/**
 * Live means live. An audit found blueprint steps read done on their tickets while docs/blueprint/steps.json read
 * them partly; the owner's yes on it: "dispatch the full-scale fix". A row whose title names a blueprint step ("Blueprint step 3, iteration 2: ...") is held at review as
 * "needs evidence" until steps.json reads that step live. One rule with scripts/blueprint_steps.py step_hold (the pre-commit
 * hook and card_qc.py call that one).
 */
const STEP_TITLE = /\bblueprint step (\d+)\b/gi;
export const STEPS_FILE = "docs/blueprint/steps.json";

type Step = { step: number; state?: string; fact?: string };

/** the one blueprint step a title names, else undefined (none, or several). */
export function stepOf(title: string): number | undefined {
  const found = new Set([...(title ?? "").replace(/[`*_]/g, "").matchAll(STEP_TITLE)].map((m) => Number(m[1])));
  return found.size === 1 ? [...found][0] : undefined;
}

/** why a row with this title may not reach review yet, or undefined. No steps.json, or the step not in it, holds too. */
export function stepHold(title: string, doc: { steps?: Step[] } | undefined): string | undefined {
  const n = stepOf(title);
  if (n === undefined) return undefined;
  const step = (doc?.steps ?? []).find((s) => s.step === n);
  if (step?.state === "live") return undefined;
  const state = step ? (step.state ?? "unknown") : "not read";
  return `blueprint step ${n} reads ${state} in ${STEPS_FILE}${step?.fact ? ` (${step.fact})` : ""}: a step's ticket reaches review only when its production number reads it live`;
}

/** the repo's steps.json, read fresh (the timer rewrites it every 10 minutes), or undefined when it has none. */
export function readSteps(repoDir: string): { steps?: Step[] } | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(repoDir, STEPS_FILE), "utf8"));
  } catch {
    return undefined;
  }
}
