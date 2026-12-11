import { REVIEW_RULE } from "./review/review.js";
import { autonomyRule } from "./autonomy.js";
import { askWritingRules, VISUAL_FIRST_RULE } from "./inbox/asks.js";

/**
 * A Delivery Manager's wake prompt was 125 KB, much of it
 * long rules repeated word for word every wake that a wake only needs at one moment (writing an ask, setting a row to
 * review, making a page). Each such rule now lives here, served whole at GET /api/wake-rules?part=<part>, and the wake
 * carries one line that says when to read it. Nothing is dropped: the same constants, word for word.
 */
export const WAKE_RULE_PARTS = {
  review: { when: "before you set a row to review, write its card, record its followups or close a row he approved", rules: () => [REVIEW_RULE] },
  asks: { when: "before you write an ask", rules: () => askWritingRules() },
  pages: { when: "before you make a page, card evidence, report or proposal for him", rules: () => [VISUAL_FIRST_RULE] },
  autonomy: { when: "before you file, ready or start a row his words did not ask for", rules: () => [autonomyRule()] },
} as const;
export type WakeRulePart = keyof typeof WAKE_RULE_PARTS;
export const isWakeRulePart = (p: unknown): p is WakeRulePart => typeof p === "string" && Object.hasOwn(WAKE_RULE_PARTS, p);

/** the text GET /api/wake-rules serves: one part, or every part under its own heading. */
export function wakeRulesText(part?: string): string | undefined {
  if (part && !isWakeRulePart(part)) return undefined;
  const parts = (part ? [part] : Object.keys(WAKE_RULE_PARTS)) as WakeRulePart[];
  return parts.map((p) => [`## ${p}: read ${WAKE_RULE_PARTS[p].when}`, ...WAKE_RULE_PARTS[p].rules()].join("\n")).join("\n\n") + "\n";
}

/** the one line a wake carries in place of a part. */
export const wakeRulePointer = (part: WakeRulePart, base?: string) =>
  `read the whole rule, word for word, ${WAKE_RULE_PARTS[part].when}: \`curl -sS '${base ? `${base}/api` : "<Console API below>"}/wake-rules?part=${part}'\``;
