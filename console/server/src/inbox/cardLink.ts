import type { WaitingItem } from "./waiting.js";

/**
 * E948-S269 (the owner, chat 6 Dec 21:32Z, his screenshot of the house card "What do you decide on Five quick questions so we
 * stop going in circles?" with no link and none of its five questions: "the cards need to have a url ... never i don't never
 * want to see a card that that has no URL with it"): the one link a card in his inbox opens, read the same way for every
 * card (an ask, an ask raised through the API) and on every face it has (the full card, the short status
 * row the inbox draws when the full card is not in its list, the voice).
 *
 * The page the card is about, in this order: the link its question opens with, its steps page, its context link, then the
 * first full web link in its words (context prose, options, recommendation, impact, steps, why, risk). A line of a spine on
 * GitHub never counts (where the team writes, not what he opens), nor a thread link. Only a full address counts
 * (`https://…`, or `http://…` for a tailnet page): a bare `x.com` is not a link he can tap.
 *
 * inbox/waiting.ts holds every open item without one ("nothing to check", ask gate rule 16), so whatever reaches him has it.
 */

/** A markdown file on GitHub (a spine, an epic, a ticket file): where the team writes. */
const SPINE_ON_GITHUB = /^https?:\/\/github\.com\/[^\s]+\.md\b/i;
/** The links the console adds to every item: the spine line it was read from, the row it unblocks. */
const SPINE_LINE_LABEL = /·\s*(?:Waiting on|row\b)/i;
/** an epic or spine file: the team's working page, never the page a card explains itself with. */
const EPIC_FILE = /\/blob\/[^/]+\/(?:.*\/)?(?:EPIC[^/]*|root|spines\/[^/]+)\.md\b/i;
const URL_RE = /https?:\/\/[^\s<>"'`)\]]+/g;

const isPlace = (u: string | undefined): u is string => !!u && /^https?:\/\/[^\s/]+\.[^\s]/i.test(u) && !SPINE_ON_GITHUB.test(u);

/** every full web link in a text, markdown targets included, trailing punctuation dropped. */
export function fullLinksIn(text: string | null | undefined): string[] {
  if (!text) return [];
  const t = text.replace(/!?\[[^\]]*\]\(([^)\s]+)\)/g, " $1 ");
  return [...t.matchAll(URL_RE)].map((m) => m[0].replace(/[.,;:!?…]+$/, ""));
}

export type LinkCard = Pick<WaitingItem, "question" | "contextLinks"> &
  Partial<Pick<WaitingItem, "stepsLink" | "contextText" | "options" | "recommendation" | "impact" | "steps" | "whyYou" | "risk" | "title">>;

/** The one link the card opens, or undefined when it shows him only text. */
export function cardLink(it: LinkCard): string | undefined {
  const lead = /^\s*\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/i.exec(it.question ?? "")?.[1] ?? /^\s*(?:mac page\s*:\s*)?(https?:\/\/[^\s)]+?)[.,;:]?(?=\s|$)/i.exec(it.question ?? "")?.[1];
  if (isPlace(lead)) return lead;
  if (it.stepsLink?.url && /^https?:\/\//i.test(it.stepsLink.url)) return it.stepsLink.url;
  const ctx = (it.contextLinks ?? []).find((l) => !l.threadId && !SPINE_LINE_LABEL.test(l.label ?? "") && isPlace(l.url));
  if (ctx) return ctx.url;
  // a document the ask points at for its context (a page or note in its repo, shown as a GitHub file), never its spine line
  const doc = (it.contextLinks ?? []).find((l) => !l.threadId && !SPINE_LINE_LABEL.test(l.label ?? "") && /^https:\/\/github\.com\//i.test(l.url) && !EPIC_FILE.test(l.url));
  if (doc) return doc.url;
  const words = [it.question, it.contextText, ...(it.options ?? []), it.recommendation, it.impact, it.steps, it.whyYou, it.risk];
  return words.flatMap(fullLinksIn).find(isPlace);
}

/**
 * Whether the floor applies: an open ask he would see as a card (a spine ask or one raised through the API), not an FYI.
 * A free-text line with no coded ask is never his card (it counts nowhere, a defect for its owner: T13-S14).
 */
export function onHisList(it: Pick<WaitingItem, "state" | "decidedBy" | "gate" | "doneAt" | "source">): boolean {
  return (it.source === "ask" || it.source === "needs_jordi") && it.state === "open" && !it.decidedBy && it.gate !== "future" && it.doneAt === undefined;
}
