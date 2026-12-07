import { anthropicJson } from "../textModel.js";
import { CARD_LIMITS, mergedDeliveredMax, plainProblem } from "./card.js";

/**
 * E948-S278 iteration 3 (the owner 7 Dec 13:19Z, vn_4d878ee8): "Have a guy that takes the two guys and creates a third guy
 * that is not either one, it's the mixture of the two, and supersedes them and includes everything they had into a single
 * thing that I read."
 *
 *   card A ─┐                        ┌─ one title, one source, one goal
 *           ├─▶ the merger (Haiku) ─▶├─ every delivered point of both, once
 *   card B ─┘                        └─ one link, one question; each card's own link stays in its made-from line
 *
 * The merged card replaces the card that stays (scripts/card_merge.py writes it into the repo with `made_from:`), so his
 * inbox shows one card he reads, never two stacked. Card text rules are checked here (three delivered lines a card, nine at most); a
 * reply that breaks one is asked again, at most twice more, with the problems named, then refused (the inbox keeps both cards whole meanwhile, nothing is lost).
 */

export interface MergePart {
  ref: string;
  title: string;
  goal?: string;
  source?: string;
  delivered: string[];
  evidence?: string;
  look?: string;
  decision?: string;
  options?: string[];
}

export interface MergedFields {
  title: string;
  goal: string;
  source: string;
  delivered: string[];
  evidence: string;
  look: string;
  decision: string;
  options: string[];
}

export const MERGE_SYSTEM = `You merge two or more review cards for one busy owner into ONE new card he reads once.
The new card is not either card: it is the mixture of them, supersedes them, and keeps everything they had.
Rules:
- title: one complete sentence in the past tense, 12 words or fewer, saying what the work made or found across all cards and what it is for. Never say cards were merged, folded or combined: he reads the result, not how it was put together.
- goal: 12 words or fewer, the shared goal.
- source: 20 words or fewer. Keep the owner's own quoted words from the cards, in quotes, with their dates. Keep any markdown links the sources had.
- delivered: as few lines as hold everything, never more than the limit the message gives. Each starts with ✓ or ✗ and is 12 words or fewer, counting the words inside a link but not its url. Count the words of each line before you answer. Together they must cover every point every card delivered and every ✗ it admitted. Combine related points; never drop one. A ✗ that another card delivers, or that the merged card itself now is, is done: write it as that ✓ once, never as a ✗. Keep a card's link inside its line as a markdown link [words](url) when it fits; each card's own page stays linked under the card anyway.
- evidence: one markdown link [label](url), taken exactly from one card (the one that best shows the whole result).
- look: 14 words or fewer, what to look at behind that link.
- decision: one plain question for the owner, then the team's recommendation, 15 words or fewer, covering what each card asked.
- options: 2 to 4 buttons "<answer>: <what happens next>", merged from the cards' options; [] when no card had options.
Plain words only: no semicolons, no brackets ( ), no slashes / and no pipes outside links, no codes like E907-S3, no file paths, never the word approve. Never invent a link or a fact the cards do not hold.`;

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    title: { type: "string" },
    goal: { type: "string" },
    source: { type: "string" },
    delivered: { type: "array", items: { type: "string" } },
    evidence: { type: "string" },
    look: { type: "string" },
    decision: { type: "string" },
    options: { type: "array", items: { type: "string" } },
  },
  required: ["title", "goal", "source", "delivered", "evidence", "look", "decision", "options"],
};

/** the parts as the merger reads them: each card whole, its links kept. */
export function partsText(parts: MergePart[]): string {
  return parts
    .map((p, i) =>
      [
        `Card ${i + 1}:`,
        `title: ${p.title}`,
        p.goal ? `goal: ${p.goal}` : "",
        p.source ? `source: ${p.source}` : "",
        `delivered:\n${p.delivered.map((d) => `  - ${d}`).join("\n")}`,
        p.evidence ? `evidence: ${p.evidence}` : "",
        p.look ? `look: ${p.look}` : "",
        p.decision ? `decision: ${p.decision}` : "",
        p.options?.length ? `options:\n${p.options.map((o) => `  - ${o}`).join("\n")}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    )
    .join("\n\n");
}

const URLS = (t: string) => [...t.matchAll(/https?:\/\/[^\s)\]>"']+/g)].map((m) => m[0].replace(/[.,;:]+$/, ""));

/** what breaks the card rules or drops a link in a merged card, [] when it is whole. */
export function mergedProblems(m: MergedFields, parts: MergePart[], cards = parts.length): string[] {
  const most = mergedDeliveredMax(cards);
  const out: string[] = [];
  const p = (label: string, text: string, max: number) => {
    const e = plainProblem(label, text, max);
    if (e) out.push(e);
  };
  for (const [label, v] of [["the title", m.title], ["the goal", m.goal], ["the source", m.source], ["the decision", m.decision]] as const) if (!v) out.push(`${label} is empty`);
  p("the title", m.title, CARD_LIMITS.title);
  p("the goal", m.goal, CARD_LIMITS.goal);
  p("the source", m.source, CARD_LIMITS.source);
  p("the decision", m.decision, CARD_LIMITS.decision);
  p("the look line", m.look, CARD_LIMITS.look);
  if (m.delivered.length < CARD_LIMITS.deliveredMin || m.delivered.length > most) out.push(`it has ${m.delivered.length} delivered lines, it needs 1 to ${most}`);
  m.delivered.forEach((d, i) => {
    if (!/^[✓✗]\s/.test(d.trim())) out.push(`delivered line ${i + 1} does not start with ✓ or ✗`);
    p(`delivered line ${i + 1}`, d.replace(/^[✓✗]\s*/, ""), CARD_LIMITS.delivered);
  });
  if (!URLS(m.evidence).length) out.push("the evidence has no link");
  if (m.options.length === 1 || m.options.length > 4) out.push(`it has ${m.options.length} options, it needs none or 2 to 4`);
  // everything they had: every link of every card is still in the merged card
  // the main link is one a card had (each card's own link is also kept under the card, in its made-from line)
  const had = new Set(parts.flatMap((x) => URLS([x.evidence ?? "", x.source ?? "", ...x.delivered].join(" "))));
  const main = URLS(m.evidence)[0];
  if (main && !had.has(main)) out.push(`the evidence link ${main} is in no card: take it exactly from one card`);
  return out;
}

const clean = (m: MergedFields): MergedFields => ({
  title: m.title.trim(),
  goal: m.goal.trim(),
  source: m.source.trim(),
  delivered: m.delivered.map((d) => d.trim()).filter(Boolean),
  evidence: m.evidence.trim(),
  look: m.look.trim(),
  decision: m.decision.trim(),
  options: m.options.map((o) => o.trim()).filter(Boolean),
});

export type MergeCall = (system: string, user: string) => Promise<{ value: MergedFields; costUsd: number }>;

export const anthropicMerger =
  (key: () => Promise<string | undefined>, f: typeof fetch = fetch): MergeCall =>
  (system, user) =>
    anthropicJson<MergedFields>(key, f, { system, user, schema: SCHEMA, maxTokens: 16000, timeoutMs: 180_000, effort: "low" });

/** one merged card from the parts: asked once, then up to twice more with what was wrong; throws when it is still not whole. */
export async function mergeCards(call: MergeCall, parts: MergePart[], cards = parts.length): Promise<{ card: MergedFields; costUsd: number; tries: number }> {
  if (parts.length < 2) throw new Error("a merge needs two cards or more");
  // a part may itself be a merge of earlier cards (the script merges many a few at a time): the limit counts every card
  const n = Math.max(cards, parts.length);
  const base = `${partsText(parts)}\n\nThese hold ${n} cards in all: at most ${mergedDeliveredMax(n)} delivered lines.`;
  let cost = 0;
  let problems: string[] = [];
  for (let tries = 1; tries <= 3; tries++) {
    const user = problems.length ? `${base}\n\nYour last merged card broke these rules, fix every one:\n${problems.map((x) => `- ${x}`).join("\n")}` : base;
    const r = await call(MERGE_SYSTEM, user);
    cost += r.costUsd;
    const card = clean(r.value);
    problems = mergedProblems(card, parts, n);
    if (!problems.length) return { card, costUsd: cost, tries };
  }
  throw new Error(`the merged card still breaks the card rules: ${problems.join("; ")}`);
}
