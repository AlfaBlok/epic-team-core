import type { DB } from "../db.js";
import { ownerName, sites } from "../identity.js";

/**
 * The owner, after an urgent ask of his went unanswered: "I didn't get anything urgent in my inbox, and I didn't get
 * anything on my WhatsApp". His ask went to another world as an urgent desk note; its manager's wake failed on a seat's
 * usage limit and nothing reached him.
 *
 * The watch over his urgent asks (an urgent desk note that carries his own ask, desk/inbox.ts `hisAsk`), on every tick:
 * 1. received: at once, an urgent inbox card and a WhatsApp saying it arrived and who works it;
 * 2. the desk answers itself: when the owning manager's wake fails (usage limit, no thread, error, held) or the note is
 *    still open 10 minutes after it arrived, an urgent card and a WhatsApp with what the desk has, saying so; a manager
 *    of the home world is woken to answer it in full (`rescue`), when the failed one is another;
 * 3. the answer: when the note is answered, its answer goes as an urgent card and a WhatsApp too.
 * 4. kept open: an urgent card of his that a team closed itself (`[answered <code> … @<persona>]`, never his
 *    press) comes back as an open card that says what changed and links the answer's own place. No WhatsApp.
 * Each step once per note (table `urgent_asks`, a delivery log: the cards themselves live in the spines, root L-45).
 *
 * A lost answer (an answer card never written, `git fetch timed out after 45000 ms`,
 * its WhatsApp dropped by the day's cap): a step whose card or WhatsApp failed is tried again on later ticks,
 * URGENT_RETRY_FIRST_MS then doubling up to URGENT_RETRY_MAX_GAP_MS, for URGENT_RETRY_FOR_MS, until both went. Only the
 * step still current is retried (a received notice is not, once the desk or the owner answered).
 */

/** the owner's urgent ask with no answer after this long: the desk answers itself. */
export const URGENT_ANSWER_MS = 10 * 60_000;
/** a note first seen older than this (a deploy, a re-clone) is recorded, nothing sent: only new asks are told. */
export const URGENT_SEED_MS = 2 * 3600_000;
/** the most of the note's own words a card or a WhatsApp carries. */
export const URGENT_EXCERPT_MAX = 700;
/** the first retry of a failed card or WhatsApp after this long, then each gap doubles up to the max. */
export const URGENT_RETRY_FIRST_MS = 60_000;
export const URGENT_RETRY_MAX_GAP_MS = 30 * 60_000;
/** retries stop this long after the step was first tried (the ask is stale by then; the log keeps the failure). */
export const URGENT_RETRY_FOR_MS = 24 * 3600_000;
/** a team-closed urgent card is brought back for asks this recent; older ones are history. */
export const URGENT_KEEP_MS = 2 * 86_400_000;
/** the what-changed line of an answer that already went to him on WhatsApp or by email. */
const SENT_CHANGED = "it went to you on WhatsApp or by email; here it is in your inbox too";

export interface UrgentNoteSeen {
  /** `<repo>:<file>`, the note's one id. */
  key: string;
  /** the receiving repo's home milestone (whose Delivery Manager owns it; its spine takes the cards). */
  milestoneId: string;
  /** that team in his words (the milestone's title). */
  team: string;
  file: string;
  about: string;
  body: string;
  /** the note's `source:` field, when it has one (where and when he said it). */
  source?: string;
  status: string;
  /** where its answer is (`answered:`), as the receiver wrote it. */
  answered?: string;
  /** when it reached the checkout (or was answered: the file's mtime). */
  at: string;
  test?: boolean;
  testFail?: boolean;
}

export type OwnerState = { state: "working" } | { state: "failed"; why: string };

export interface UrgentAskDeps {
  db: DB;
  /** every world's urgent asks of his, open or answered. */
  notes(): Promise<UrgentNoteSeen[]>;
  /** how the note's owner fares since it arrived: a wake that failed or was held, or no manager on, is `failed`. */
  owner(n: UrgentNoteSeen, sinceMs: number): OwnerState;
  /** one urgent inbox card in the note's home spine; its ask code, or why it was not written. */
  card(n: UrgentNoteSeen, question: string): Promise<{ code?: string; error?: string }>;
  /** take a card of this watch out (the next one replaces it). */
  retire(n: UrgentNoteSeen, code: string, why: string): Promise<unknown>;
  /** one WhatsApp to the owner, once per key; a TEST one says TEST. */
  whatsapp(key: string, text: string, test: boolean): Promise<{ ok: boolean; receipt?: string; error?: string }>;
  /** a manager that answers instead of the failed owner: its run id, or why none. */
  rescue?(n: UrgentNoteSeen, text: string): Promise<{ run?: string; why?: string }>;
  /** the answer's words, read from where `answered:` points (a reply note), else the field itself. */
  answerOf?(n: UrgentNoteSeen): string | undefined;
  /** an FYI line in the note's home spine (an answer already sent to him): its code, or why it was not written. */
  fyi?(n: UrgentNoteSeen, about: string, answer: string, why: string): Promise<{ code?: string; error?: string }>;
  /**
   * the result's page, when it answers (2xx/3xx): its own one-line answer (the page shell's punchline, else its
   * description or first paragraph). Undefined while it is not live. The answer card waits for it when the note only
   * placed the work, and carries that answer, not only the link.
   */
  resultOf?(url: string): Promise<{ answer?: string; own?: boolean } | undefined>;
  /** the ask line of `code` in the note's home spine as it reads now (open or closed), or undefined when it is gone. */
  lineOf?(n: UrgentNoteSeen, code: string): Promise<string | undefined>;
  /**
   * Are two urgent asks' subjects (topicOf each note's about) the same subject in other words? The console's
   * meaning judge (inbox/sameMeaning.ts epicCall); undefined while a pair waits to be judged.
   */
  sameSubject?(a: string, b: string, refs: { a: string; b: string }): "same" | "border" | "different" | undefined;
  /** the owner's name on his own `[answered … @<name>]` lines (default: the console's owner name). */
  ownerName?: string;
  now?: () => Date;
}

interface Row {
  key: string;
  milestone_id: string;
  file: string;
  about: string;
  arrived_at: string;
  test: number;
  seeded: number;
  ack_at: string | null;
  ack_card: string | null;
  ack_wa: string | null;
  fallback_at: string | null;
  fallback_why: string | null;
  fallback_card: string | null;
  fallback_wa: string | null;
  rescue: string | null;
  answer_at: string | null;
  answer_card: string | null;
  answer_wa: string | null;
  retries: number;
  retry_at: string | null;
  answer_wait: string | null;
  answer_wait_at: string | null;
  answer_check_at: string | null;
  answer_links: string | null;
  answer_base: string | null;
  kept_card: string | null;
  kept_at: string | null;
  superseded: string | null;
}

export function ensureUrgentAskTable(db: DB): void {
  db.exec(`CREATE TABLE IF NOT EXISTS urgent_asks (
    key TEXT PRIMARY KEY, milestone_id TEXT NOT NULL, file TEXT NOT NULL, about TEXT NOT NULL, arrived_at TEXT NOT NULL,
    test INTEGER NOT NULL DEFAULT 0, seeded INTEGER NOT NULL DEFAULT 0,
    ack_at TEXT, ack_card TEXT, ack_wa TEXT,
    fallback_at TEXT, fallback_why TEXT, fallback_card TEXT, fallback_wa TEXT, rescue TEXT,
    answer_at TEXT, answer_card TEXT, answer_wa TEXT
  )`);
  // how often a failed step was tried again, and when next
  const cols = new Set((db.prepare("PRAGMA table_info(urgent_asks)").all() as { name: string }[]).map((c) => c.name));
  if (!cols.has("retries")) db.exec("ALTER TABLE urgent_asks ADD COLUMN retries INTEGER NOT NULL DEFAULT 0");
  if (!cols.has("retry_at")) db.exec("ALTER TABLE urgent_asks ADD COLUMN retry_at TEXT");
  // an answered note that holds no answer yet (a placement, a worker running): why, since when, next look
  for (const c of ["answer_wait", "answer_wait_at", "answer_check_at"]) if (!cols.has(c)) db.exec(`ALTER TABLE urgent_asks ADD COLUMN ${c} TEXT`);
  // the pages an answer card showed him (url → that page's answer), each result page's answer when first
  // looked at (so a page that still shows the old answer is never sent as the new one), and the card that brought back
  // an urgent card a team closed itself
  for (const c of ["answer_links", "answer_base", "kept_card", "kept_at", "superseded"]) if (!cols.has(c)) db.exec(`ALTER TABLE urgent_asks ADD COLUMN ${c} TEXT`);
}

/** a field of an ask line never splits on the note's own dashes; one line, no code spans or command lines. */
export function plain(s: string, max = URGENT_EXCERPT_MAX): string {
  const t = s
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, (_m, c: string) => (/\bpython3?\b|\bcurl\b|\/\S+\.py\b|--\w/.test(c) ? "" : c))
    .replace(/\s+[—–]\s+|\s+--?\s+/g, ", ")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > max ? `${t.slice(0, max - 1).replace(/\s+\S*$/, "")}…` : t;
}

/** the note's topic in his words: its `about` without the URGENT and TEST marks. */
export const topicOf = (about: string) => plain(about.replace(/^\s*(?:(?:re|urgent|test)\b[\s:.,!-]*)+/i, ""), 200).replace(/[.\s]+$/, "") || "your urgent ask";

/** what the desk has: the answer text the note carries (`Text: …`), else its words. */
export function whatWeHave(body: string): string {
  const t = /\bText:\s*([\s\S]+)/.exec(body)?.[1] ?? body;
  return plain(t);
}

/**
 * The owner, vn_ab06c89c: "I didn't get anything urgent in my inbox". The ask gate held every urgent card as "it does
 * not name what of his it answers", because a card carried only the note's topic. Each card now quotes his own words from the note and names where he said them (askGate.ts HIS_WORDS, HIS_ASK_ID).
 */
export const URGENT_QUOTE_MAX = 240;
const QUOTE_RE = /"([^"\n]{12,}?)"|“([^”\n]{12,}?)”/;
const SOURCE_RE = /\bLog\/\d{4}-\d{2}-\d{2}\.md#\^e-[0-9a-f]{6}\b|\bvn_[0-9a-f]{6,}\b|\bcall_[0-9a-f]{6,}\b|#\^e-[0-9a-f]{6}\b/i;

/** his own words the note carries (its first quote) and where he said them (a Log link, voice note or call id). */
export function hisWordsOf(n: Pick<UrgentNoteSeen, "body" | "source">): {
  quote?: string;
  source?: string;
} {
  const m = QUOTE_RE.exec(n.body);
  let quote = m ? plain(m[1] ?? m[2], 100_000).replace(/["“”]/g, "'") : undefined;
  if (quote && quote.length > URGENT_QUOTE_MAX) quote = `${quote.slice(0, URGENT_QUOTE_MAX - 1).replace(/\s+\S*$/, "")}…`;
  const source = SOURCE_RE.exec(n.body)?.[0] ?? (n.source ? (SOURCE_RE.exec(n.source)?.[0] ?? plain(n.source, 120)) : undefined);
  return { ...(quote ? { quote } : {}), ...(source ? { source } : {}) };
}

/** the card's line of his words: `Your words: "…" (Log/…#^e-…).`; empty when the note has neither. */
export function yourWords(n: Pick<UrgentNoteSeen, "body" | "source">): string {
  const { quote, source } = hisWordsOf(n);
  if (quote) return ` Your words: "${quote}"${source ? ` (${source})` : ""}.`;
  return source ? ` Your ask: ${source}.` : "";
}

const hhmm = (iso: string) => `${iso.slice(11, 16)} UTC`;
const testLead = (test: boolean) => (test ? "TEST. " : "");
const OPTIONS = "options: Got it: nothing more to do | Not enough: say what you still need";
/**
 * E948-S256 (his voice note vn_ed394956, 5 Dec: "all the cards need to give me a URL at least"): a received or desk-answer
 * card links the team's page where his ask is worked, so it is never text alone. An answer card links its result, or the
 * ask gate holds it as "nothing to check" and its team is told to add the link.
 */
export function teamPageOf(n: Pick<UrgentNoteSeen, "milestoneId" | "about">): string {
  const base = sites().teamUrl.replace(/\/+$/, "");
  return base && n.milestoneId ? ` Where the team works on it: ${base}/milestones/${encodeURIComponent(n.milestoneId)}?focus=${encodeURIComponent(topicOf(n.about).slice(0, 60))} .` : "";
}

export function ackQuestion(n: UrgentNoteSeen, arrivedAt: string): string {
  return (
    `Urgent. ${testLead(!!n.test)}Your urgent ask reached ${n.team} at ${hhmm(arrivedAt)}: ${topicOf(n.about)}.${yourWords(n)} ` +
    `Its manager works on it now, and the answer comes here and on WhatsApp. If it cannot answer within 10 minutes, the desk answers you itself.${teamPageOf(n)}` +
    ` — label: urgent — about: ${topicOf(n.about)} — ${OPTIONS} — context: his urgent ask, desk note ${n.file}`
  );
}
export const ackText = (n: UrgentNoteSeen, arrivedAt: string) =>
  `Received: ${topicOf(n.about)}\n${n.team} works on it now (since ${hhmm(arrivedAt)}). The answer comes here and in your inbox. If it cannot answer within 10 minutes, the desk answers you itself.`;

export function fallbackQuestion(n: UrgentNoteSeen, why: string, rescued?: string): string {
  return (
    `Urgent. ${testLead(!!n.test)}${n.team} could not answer your urgent ask in time, so the desk answers itself: ${topicOf(n.about)}.${yourWords(n)} ` +
    `Why: ${plain(why, 200)}. What the desk has now: ${whatWeHave(n.body)}. ` +
    (rescued ? `The desk woke ${rescued} to answer it in full; that answer comes here and on WhatsApp too.` : `The desk keeps it open and tells you here and on WhatsApp when it is answered.`) +
    teamPageOf(n) +
    ` — label: urgent — about: ${topicOf(n.about)} — ${OPTIONS} — context: his urgent ask, desk note ${n.file}`
  );
}
export const fallbackText = (n: UrgentNoteSeen, why: string, rescued?: string) =>
  `${topicOf(n.about)}\n${n.team} could not answer in time (${plain(why, 160)}), so the desk answers itself. What we have now: ${whatWeHave(n.body)}\n` +
  (rescued ? `${rescued} is answering it in full now.` : `The desk tells you when it is answered.`);

/**
 * The owner, on an urgent answer card: "I don't see the actual analysis or answer". The watch raised "The answer to your urgent
 * ask" from a reply that only said a worker was running (the result landed later on its page), turned placement notes
 * into decide asks, and asked him to decide on answers already sent to him by WhatsApp and email. Now the answer step
 * first judges what the reply holds:
 * - `answer`: the answer itself, or (for a note that only placed the work) its result's link once that page is live;
 *   the card shows the result's link;
 * - `sent`: it says it was already sent to him on WhatsApp or email: an FYI `[answered …]` line, never a decide ask,
 *   and no second WhatsApp;
 * - `wait`: a placement or "worker running" note whose result is not live yet, or no readable answer: nothing is
 *   raised; the watch looks again every URGENT_WAIT_CHECK_MS for URGENT_RETRY_FOR_MS.
 */
export const URGENT_WAIT_CHECK_MS = 5 * 60_000;
const URL_RE = /\bhttps?:\/\/[^\s)"'<>\]]+/g;
/** the links a reply holds, in order, once each. */
export const linksIn = (s: string) => [...new Set((s.match(URL_RE) ?? []).map((u) => u.replace(/[.,;:!?]+$/, "")))];
/** a reply that only says where the work went or that it is under way. */
export const PLACED_RE =
  /\b(?:placed|filed|queued|dispatched)\s*:|\b(?:worker|run|agent)s?\s+(?:is\s+|are\s+)?(?:running|started|working)\b|\bdue\s+(?:today|tomorrow|tonight|by|at|before|in)\b|\bwill\s+(?:land|be\s+(?:ready|live|done|at))\b|\bunder\s+way\b|\bin\s+progress\b/i;
/** a reply that says the answer already reached him on WhatsApp or by email. */
export const SENT_RE =
  /\balready\s+(?:sent|delivered|answered)\b|\b(?:sent|delivered|answered|done)\b[^.;\n]{0,60}?\b(?:on|by|via|over|in|to)\s+(?:his\s+|your\s+|him\s+(?:on|by|via)\s+)?(?:whatsapp|e-?mail)\b|\bwhatsapp:[0-9A-Za-z]{6,}:sent\b/i;
/** an `answered:` field that only points at a reply note (`owner/repo:desk/inbox/….md`): no words of its own. */
const REF_RE = /^[\w.-]+\/[\w.-]+:\S+\.md$/;

export type AnswerVerdict = { kind: "answer"; text: string; links: string[]; result?: string } | { kind: "sent"; text: string; links: string[] } | { kind: "wait"; why: string; links: string[] };

/** what the reply holds (see above); `live` are its links whose page answers now, each with the page's own answer. */
export function judgeAnswer(text: string | undefined, live: Array<{ url: string; answer?: string; same?: boolean }> = []): AnswerVerdict {
  const t = text?.trim();
  if (!t)
    return {
      kind: "wait",
      why: "no answer to read yet (its reply note is not readable)",
      links: [],
    };
  const links = linksIn(t);
  if (SENT_RE.test(t)) return { kind: "sent", text: t, links };
  if (PLACED_RE.test(t)) {
    // a live page with its answer in it: a page that answers but says nothing yet is not the answer, and neither is a
    // page that still shows the answer he had (an answer card once linked a plan page before its new round landed)
    const up = live.filter((l) => links.includes(l.url) && !!l.answer?.trim() && !l.same);
    if (up.length)
      return {
        kind: "answer",
        text: t,
        links: up.map((l) => l.url),
        result: up.map((l) => l.answer!.trim()).join(" "),
      };
    const mine = live.filter((l) => links.includes(l.url));
    return {
      kind: "wait",
      why: !links.length
        ? "the note only placed the work, with no result link"
        : mine.some((l) => l.same)
          ? "its result page still shows the answer he had"
          : mine.length
            ? "its result page is live but holds no answer yet"
            : "the work is placed and its result is not live yet",
      links,
    };
  }
  return { kind: "answer", text: t, links };
}

/** a placement's own words once its result is live: no "worker running, due today at" left in them. */
const unplaced = (t: string) =>
  t
    .replace(/\b(?:placed|filed|queued|dispatched)\s*:\s*/gi, "")
    .replace(/,?\s*(?:a\s+)?(?:worker|run|agent)s?\s+(?:is\s+|are\s+)?(?:running|started|working)\b/gi, "")
    .replace(/,?\s*due\s+(?:today|tomorrow|tonight)?\s*(?:by|at|before|in)?\s*/gi, " ");

/** the page found: "The answer: <its answer>." then the reply's own words, without the placement words. */
const withResult = (answer: string, links: string[], result?: string) =>
  `${result ? `The answer: ${plain(result, 400).replace(/[.\s]+$/, "")}. ` : ""}${links.length && PLACED_RE.test(answer) ? `What the page holds: ${unplaced(answer)}` : answer}`;

/** the card's one line of what changed against what he had; empty when there is nothing to say. */
export const changedLine = (changed?: string) => (changed?.trim() ? ` What changed: ${plain(changed, 360).replace(/[.\s]+$/, "")}.` : "");

/** what changed on a result page: what it showed before (when known) and what it shows now. */
export function pageChange(before: string | undefined, now: string | undefined): string | undefined {
  const b = before?.trim() ? plain(before, 160).replace(/[.\s]+$/, "") : undefined;
  const a = now?.trim() ? plain(now, 200).replace(/[.\s]+$/, "") : undefined;
  if (b && a && b !== a) return `before, '${b.replace(/'/g, "")}'; now, '${a.replace(/'/g, "")}'`;
  if (a && !b) return `new answer, '${a.replace(/'/g, "")}'`;
  return undefined;
}

export function answerQuestion(n: UrgentNoteSeen, answer: string, links: string[] = [], result?: string, changed?: string): string {
  const res = links.length ? ` The result: ${links.join(" , ")} .` : "";
  const words = plain(withResult(answer, links, result));
  return (
    `Urgent. ${testLead(!!n.test)}The answer to your urgent ask: ${topicOf(n.about)}.${changedLine(changed)}${yourWords(n)}${res} ${words}` +
    ` — label: urgent — about: ${topicOf(n.about)} — ${OPTIONS} — context: his urgent ask answered, desk note ${n.file}`
  );
}
export const answerText = (n: UrgentNoteSeen, answer: string, links: string[] = [], result?: string) =>
  `Answer: ${topicOf(n.about)}\n${links.length ? `The result: ${links.join(" ")}\n` : ""}${plain(withResult(answer, links, result), 3000)}`;

/**
 * The owner: "why did I have to ask for it specifically". An urgent answer card was closed by its team's manager minutes
 * after it was raised ("dropped, not his ask: it repeats" the notice), and another was flipped to answered with the
 * answer appended; neither ever showed as open. A team-closed
 * urgent card comes back as this open card: what changed against what he had, the answer's own link, the team's words.
 */
export const KEPT_RE = (code: string) => new RegExp(`\\[answered\\s+${code.replace(/[-]/g, "\\-")}\\b\\s+\\S+\\s+@([^\\]\\s·]+)`, "i");
/** the closing words of an `[answered …]` line: its `— answer:` field (to the next field), else the text after the tag. */
export function closingWords(line: string): string {
  const a = /\s[—–]\s+answer:\s*([\s\S]*?)(?=\s[—–]\s+(?:why|rollback|context|label|about|options):|$)/i.exec(line)?.[1];
  // the tag's own note (`· answered by … on WhatsApp`), without its done marks (`· done <date> <sha>`), which a spine
  // reader takes as the end of the question; no `·` is kept, for the same reason
  const tagged = /\[answered[^\]]*?·\s*([^\]]+)\]/i
    .exec(line)?.[1]
    ?.split("·")
    .map((x) => x.trim())
    .filter((x) => x && !/^done\b/i.test(x))
    .join("; ");
  return plain([a, tagged].filter(Boolean).join("; ") || line.replace(/^\s*[-*]\s+\[[^\]]*\]\s*/, ""), 900)
    .replace(/\s*·\s*/g, "; ")
    .replace(/\bdone\s+\d{4}-\d{2}-\d{2}(?:\s+[0-9a-f]{7,40})?/gi, "")
    .replace(/(?:;\s*)+$/, "")
    .trim();
}
/** the watch's own retire of a received or desk-answer card: not a team closing it. */
const OWN_RETIRE = /^(?:answered|the desk answered itself) in [A-Za-z0-9-]+-A\d+\.?$/i;

export function keptQuestion(n: UrgentNoteSeen, code: string, words: string, links: string[], changed?: string): string {
  const res = links.length ? ` The result: ${links.join(" , ")} .` : "";
  return (
    `Urgent. ${testLead(!!n.test)}The answer to your urgent ask, which the team closed before you saw it: ${topicOf(n.about)}.${changedLine(changed)}${yourWords(n)}${res}` +
    ` The team's words on ${code}: ${plain(words, 500)}` +
    ` — label: urgent — about: ${topicOf(n.about)} — ${OPTIONS} — context: his urgent ask answered, card ${code} closed by the team, desk note ${n.file}`
  );
}

/**
 * (the owner 5 Dec: "duplicate cards waiting on decision from me with no text at all. Many like these"):
 * his trip plan changed several times in one day, and every change of tonight's bed raised its own urgent answer card
 * , each still open. One card per subject: a newer answer card on the same subject (the same desk
 * note, the same ticket, or the same subject in other words) closes the older one as superseded by it, which leaves
 * every count (`[superseded <code> <date> by <newer>]`, so a press on the old card lands on the new one).
 */
const TICKET_RE = /\b[A-Z][A-Z0-9]{0,6}-S\d+\b/g;
/** the tickets a subject names (`TR-S170`). */
export const ticketsIn = (s: string) => new Set(s.match(TICKET_RE) ?? []);
/** the same desk note, or a ticket both subjects name: the same subject without asking the judge. */
export function sameSubjectByRule(a: { file: string; about: string }, b: { file: string; about: string }): boolean {
  if (a.file === b.file) return true;
  const ta = ticketsIn(a.about);
  for (const t of ticketsIn(b.about)) if (ta.has(t)) return true;
  return false;
}
/** a note's open answer card (the kept card, else the answer, else the desk's own answer) and when it was raised. */
function answerCardOf(row: Row): { code: string; at: string } | undefined {
  const ok = (c: string | null) => !!c && !/^(failed|retired|his:|superseded)\b/.test(c);
  if (ok(row.kept_card) && row.kept_at) return { code: row.kept_card!, at: row.kept_at };
  if (ok(row.answer_card) && row.answer_at) return { code: row.answer_card!.replace(/^fyi\s+/, ""), at: row.answer_at };
  if (!row.answer_at && ok(row.fallback_card) && row.fallback_at) return { code: row.fallback_card!, at: row.fallback_at };
  return undefined;
}
/** the why on the older card: `replaced by <code>` turns its line into `[superseded … by <code>]` (inbox/raise.ts retireAsk). */
export const supersededWhy = (code: string) => `replaced by ${code}: a newer answer to your urgent ask on the same subject`;

/** a card of this watch still open (not failed to write, not taken out already). */
const live = (code: string | null) => !!code && !/^(failed|retired)\b/.test(code);
/** the receipt or the error, as the log keeps it. */
const said = (r: { ok: boolean; receipt?: string; error?: string }) => (r.ok ? (r.receipt ?? "sent") : `failed: ${r.error ?? "unknown"}`);
/** a card that was not written (a fetch timeout, a push refused): tried again. */
const cardFailed = (code: string | null) => !!code && /^failed\b/.test(code);
/** a WhatsApp that did not go and may on a later try (`already_sent` went; an empty text never will). */
const waFailed = (wa: string | null) => !!wa && /^failed\b/.test(wa) && !/already_sent|\bempty\b/.test(wa);
/** the gap before retry number `n` (0-based): the first gap, doubling, at most the max. */
export const retryGap = (n: number) => Math.min(URGENT_RETRY_FIRST_MS * 2 ** Math.min(n, 20), URGENT_RETRY_MAX_GAP_MS);

export function createUrgentAskWatch(d: UrgentAskDeps) {
  ensureUrgentAskTable(d.db);
  const now = () => d.now?.() ?? new Date();
  const get = (key: string) => d.db.prepare("SELECT * FROM urgent_asks WHERE key = ?").get(key) as Row | undefined;
  const set = (key: string, f: Partial<Row>) => {
    const ks = Object.keys(f);
    if (!ks.length) return;
    d.db.prepare(`UPDATE urgent_asks SET ${ks.map((k) => `${k} = ?`).join(", ")} WHERE key = ?`).run(...ks.map((k) => (f as Record<string, unknown>)[k] ?? null), key);
  };
  let busy = false;
  /** the reply's words: its note, else the `answered:` field unless that only points at a note. */
  const replyOf = (n: UrgentNoteSeen) => d.answerOf?.(n) ?? (n.answered && !REF_RE.test(n.answered.trim()) ? n.answered : undefined);
  const json = <T>(s: string | null | undefined): T | undefined => {
    try {
      return s ? (JSON.parse(s) as T) : undefined;
    } catch {
      return undefined;
    }
  };
  /** what earlier answer cards of the same team showed him, page by page (url → that page's answer then). */
  const hadOf = (row: Row): Record<string, string> => {
    const had: Record<string, string> = {};
    const rows = d.db.prepare("SELECT answer_links FROM urgent_asks WHERE milestone_id = ? AND key != ? AND answer_links IS NOT NULL ORDER BY answer_at").all(row.milestone_id, row.key) as { answer_links: string }[];
    for (const r of rows) Object.assign(had, json<Record<string, string>>(r.answer_links) ?? {});
    return had;
  };
  /** what each result page showed before: an earlier card's, else this ask's first look at it. */
  const beforeOf = (row: Row, url: string) => hadOf(row)[url] ?? json<Record<string, string>>(row.answer_base)?.[url];
  async function verdictOf(n: UrgentNoteSeen, row?: Row): Promise<AnswerVerdict & { changed?: string }> {
    const text = replyOf(n);
    const links = text && PLACED_RE.test(text) && !SENT_RE.test(text) ? linksIn(text) : [];
    const live: Array<{ url: string; answer?: string; own?: boolean; same?: boolean }> = [];
    const base = { ...(json<Record<string, string>>(row?.answer_base) ?? {}) };
    const had = row ? hadOf(row) : {};
    let based = false;
    for (const url of links) {
      const r = await d.resultOf?.(url).catch(() => undefined);
      // a page first seen while the work is placed shows what he had (or nothing yet), not the new answer: it counts
      // once it changes. The first look is made within a minute of the reply, before the placed work can land.
      if (row && !(url in base)) {
        base[url] = r?.answer ?? "";
        based = true;
      }
      if (!r) continue;
      const before = had[url] ?? base[url];
      const same = !!r.answer?.trim() && before !== undefined && plain(before, 400) === plain(r.answer, 400);
      live.push({ url, ...r, ...(same ? { same: true } : {}) });
    }
    if (row && based) set(row.key, { answer_base: JSON.stringify(base) });
    const v = judgeAnswer(text, live);
    if (v.kind !== "answer" || !row) return v;
    // what changed against what he had: the page's answer then and now, else the notice he had
    const pages = v.links.map((u) => pageChange(had[u] ?? base[u], live.find((l) => l.url === u && l.own !== false)?.answer)).filter(Boolean);
    const changed = pages.length ? pages.join("; ") : row.fallback_at ? "you had the desk's holding answer; this is the team's answer" : "you had the notice that it arrived; this is the answer";
    return { ...v, changed };
  }
  /** the pages an answer card shows, each with its answer now (so a later card can say what changed). */
  async function pagesOf(links: string[]): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const url of links) {
      const r = await d.resultOf?.(url).catch(() => undefined);
      if (r?.answer?.trim() && r.own !== false) out[url] = r.answer;
    }
    return out;
  }

  async function tick(): Promise<{
    acked: string[];
    fellBack: string[];
    answered: string[];
    seeded: string[];
    retried: string[];
    kept: string[];
    superseded: string[];
  }> {
    const out = {
      acked: [] as string[],
      fellBack: [] as string[],
      answered: [] as string[],
      seeded: [] as string[],
      retried: [] as string[],
      kept: [] as string[],
      superseded: [] as string[],
    };
    if (busy) return out;
    busy = true;
    try {
      const notes = await d.notes();
      for (const n of notes) {
        const t = now();
        let row = get(n.key);
        if (!row) {
          // a note first seen long after it arrived: recorded, nothing sent (only new asks are told). One answered before
          // the watch first saw it is still new: its answer goes to him (his live ask was answered within
          // minutes, first seen answered, and nothing reached him)
          // (a re-clone makes every file new, so an answered one also needs its file's own date, today or yesterday)
          const dated = /(?:^|\/)(\d{4}-\d{2}-\d{2})-[^/]*$/.exec(n.file)?.[1];
          const fresh = !!dated && t.getTime() - Date.parse(`${dated}T00:00:00Z`) <= 2 * 86_400_000;
          const seeded = t.getTime() - Date.parse(n.at) > URGENT_SEED_MS || (n.status !== "open" && !fresh) ? 1 : 0;
          d.db.prepare("INSERT INTO urgent_asks (key, milestone_id, file, about, arrived_at, test, seeded) VALUES (?, ?, ?, ?, ?, ?, ?)").run(n.key, n.milestoneId, n.file, n.about, n.at, n.test ? 1 : 0, seeded);
          row = get(n.key)!;
          if (seeded) out.seeded.push(n.key);
        }
        if (row.seeded) continue;
        const open = n.status === "open";

        // 0. the current step's card or WhatsApp failed: try again, with a growing gap, within a day
        const step = row.answer_at ? "answer" : row.fallback_at ? "fallback" : row.ack_at ? "ack" : undefined;
        if (step && (open || step === "answer")) {
          const stepAt = Date.parse((row as unknown as Record<string, string>)[`${step}_at`]);
          const cardKey = `${step}_card` as "ack_card" | "fallback_card" | "answer_card";
          const waKey = `${step}_wa` as "ack_wa" | "fallback_wa" | "answer_wa";
          const due = !row.retry_at || t.getTime() >= Date.parse(row.retry_at);
          if ((cardFailed(row[cardKey]) || waFailed(row[waKey])) && due && t.getTime() - stepAt < URGENT_RETRY_FOR_MS) {
            const f: Partial<Row> = {
              retries: (row.retries ?? 0) + 1,
              retry_at: new Date(t.getTime() + retryGap((row.retries ?? 0) + 1)).toISOString(),
            };
            const v = step === "answer" ? await verdictOf(n, row) : undefined;
            if (cardFailed(row[cardKey]) && v?.kind !== "wait") {
              const c =
                v?.kind === "sent"
                  ? await d.card(n, answerQuestion(n, v.text, v.links, undefined, SENT_CHANGED)).catch(
                      (e) =>
                        ({ error: (e as Error).message }) as {
                          code?: string;
                          error?: string;
                        },
                    )
                  : await d
                      .card(
                        n,
                        v?.kind === "answer"
                          ? answerQuestion(n, v.text, v.links, v.result, v.changed)
                          : step === "fallback"
                            ? fallbackQuestion(n, row.fallback_why ?? "no answer in 10 minutes", row.rescue && !/^none\b/.test(row.rescue) ? "the home Delivery Manager" : undefined)
                            : ackQuestion(n, row.arrived_at),
                      )
                      .catch(
                        (e) =>
                          ({ error: (e as Error).message }) as {
                            code?: string;
                            error?: string;
                          },
                      );
              f[cardKey] = c.code ? c.code : `failed: ${c.error ?? "unknown"}`;
              if (c.code)
                for (const [k, old] of [
                  ["ack_card", row.ack_card],
                  ["fallback_card", row.fallback_card],
                ] as const)
                  if (k !== cardKey && live(old)) {
                    await d.retire(n, old!, `${step === "answer" ? "answered" : "the desk answered itself"} in ${c.code}`).catch(() => undefined);
                    f[k] = `retired ${old}`;
                  }
            }
            if (waFailed(row[waKey]) && (v === undefined || v.kind === "answer")) {
              const text =
                v?.kind === "answer"
                  ? answerText(n, v.text, v.links, v.result)
                  : step === "fallback"
                    ? fallbackText(n, row.fallback_why ?? "no answer in 10 minutes", row.rescue && !/^none\b/.test(row.rescue) ? "the home Delivery Manager" : undefined)
                    : ackText(n, row.arrived_at);
              const key = `urgent-ask:${n.key}:${step === "ack" ? "received" : step === "fallback" ? "desk-answer" : "answer"}`;
              const w = await d.whatsapp(key, text, !!n.test).catch((e) => ({ ok: false, error: (e as Error).message }));
              f[waKey] = !w.ok && /already_sent/.test(w.error ?? "") ? "sent (on an earlier try)" : said(w);
            }
            set(n.key, f);
            out.retried.push(n.key);
            console.log(`urgent ask ${n.key}: ${step} tried again (${f.retries}), card ${f[cardKey] ?? row[cardKey]}, WhatsApp ${f[waKey] ?? row[waKey]}`);
            row = get(n.key)!;
          }
        }

        // 1. received: the card and the WhatsApp at once
        if (open && !row.ack_at && !row.fallback_at) {
          const c = await d.card(n, ackQuestion(n, row.arrived_at)).catch(
            (e) =>
              ({ error: (e as Error).message }) as {
                code?: string;
                error?: string;
              },
          );
          const w = await d.whatsapp(`urgent-ask:${n.key}:received`, ackText(n, row.arrived_at), !!n.test).catch((e) => ({ ok: false, error: (e as Error).message }));
          set(n.key, {
            ack_at: t.toISOString(),
            retries: 0,
            retry_at: null,
            ack_card: c.code ?? `failed: ${c.error ?? "unknown"}`,
            ack_wa: said(w),
          });
          out.acked.push(n.key);
          console.log(`urgent ask ${n.key}: received, card ${c.code ?? c.error}, WhatsApp ${said(w)}`);
          row = get(n.key)!;
        }

        // 2. the desk answers itself: the owner failed, or 10 minutes passed with no answer
        if (open && !row.fallback_at) {
          const arrived = Date.parse(row.arrived_at);
          const o: OwnerState = n.testFail ? { state: "failed", why: "TEST: its owner was made to fail" } : d.owner(n, arrived);
          const why = o.state === "failed" ? o.why : t.getTime() - arrived >= URGENT_ANSWER_MS ? "no answer in 10 minutes" : undefined;
          if (why) {
            const r = n.test
              ? { why: "a TEST wakes no one" }
              : ((await d.rescue?.(n, fallbackText(n, why)).catch((e) => ({ why: (e as Error).message }))) ?? {
                  why: "no rescue",
                });
            const rescued = r.run ? `the home Delivery Manager` : undefined;
            const c = await d.card(n, fallbackQuestion(n, why, rescued)).catch(
              (e) =>
                ({ error: (e as Error).message }) as {
                  code?: string;
                  error?: string;
                },
            );
            const w = await d.whatsapp(`urgent-ask:${n.key}:desk-answer`, fallbackText(n, why, rescued), !!n.test).catch((e) => ({ ok: false, error: (e as Error).message }));
            set(n.key, {
              fallback_at: t.toISOString(),
              retries: 0,
              retry_at: null,
              fallback_why: why,
              fallback_card: c.code ?? `failed: ${c.error ?? "unknown"}`,
              fallback_wa: said(w),
              rescue: r.run ?? `none: ${r.why ?? "unknown"}`,
            });
            if (c.code && live(row.ack_card)) {
              await d.retire(n, row.ack_card!, `the desk answered itself in ${c.code}`).catch(() => undefined);
              set(n.key, { ack_card: `retired ${row.ack_card}` });
            }
            out.fellBack.push(n.key);
            console.log(`urgent ask ${n.key}: the desk answered itself (${why}), card ${c.code ?? c.error}, WhatsApp ${said(w)}, rescue ${r.run ?? r.why}`);
            row = get(n.key)!;
          }
        }

        // 3. the owner's answer: an urgent card and a WhatsApp too
        // only a reply that holds the answer (or its live result, changed since he had it) raises "the answer"; one
        // already sent to him is an open card too, with no second WhatsApp; a placement or "worker running" reply waits for its result, looked at every few minutes
        const due = !row.answer_check_at || t.getTime() >= Date.parse(row.answer_check_at);
        const waited = row.answer_wait_at ? t.getTime() - Date.parse(row.answer_wait_at) : 0;
        if (!open && !row.answer_at && due && waited < URGENT_RETRY_FOR_MS) {
          const v = await verdictOf(n, row);
          if (v.kind === "wait") {
            set(n.key, {
              answer_wait: v.why,
              answer_wait_at: row.answer_wait_at ?? t.toISOString(),
              answer_check_at: new Date(t.getTime() + URGENT_WAIT_CHECK_MS).toISOString(),
            });
            if (!row.answer_wait) console.log(`urgent ask ${n.key}: answered, but nothing to send yet (${v.why}); waiting for the result`);
          } else {
            // every answer is an open card to him, one already sent on WhatsApp or by email too (it was an
            // FYI line, written answered at once, so it never showed as open)
            const q = v.kind === "sent" ? answerQuestion(n, v.text, v.links, undefined, SENT_CHANGED) : answerQuestion(n, v.text, v.links, v.result, v.changed);
            const c = await d.card(n, q).catch(
              (e) =>
                ({ error: (e as Error).message }) as {
                  code?: string;
                  error?: string;
                },
            );
            // an answer already sent to him is not sent again
            const w =
              v.kind === "sent"
                ? {
                    ok: true,
                    receipt: "not sent: it already reached him on WhatsApp or by email",
                  }
                : await d.whatsapp(`urgent-ask:${n.key}:answer`, answerText(n, v.text, v.links, v.result), !!n.test).catch((e) => ({ ok: false, error: (e as Error).message }));
            const shown = await pagesOf(v.links);
            set(n.key, {
              answer_at: t.toISOString(),
              retries: 0,
              retry_at: null,
              answer_wait: null,
              answer_card: c.code ? c.code : `failed: ${c.error ?? "unknown"}`,
              answer_wa: said(w),
              ...(Object.keys(shown).length ? { answer_links: JSON.stringify(shown) } : {}),
            });
            for (const old of [row.ack_card, row.fallback_card]) if (c.code && live(old)) await d.retire(n, old!, `answered in ${c.code}`).catch(() => undefined);
            out.answered.push(n.key);
            console.log(`urgent ask ${n.key}: answered, card ${c.code ?? c.error}, WhatsApp ${said(w)}`);
            row = get(n.key)!;
          }
        }

        // 4. an urgent card of his that a team closed itself comes back open, saying what changed; no WhatsApp
        if (d.lineOf && !row.kept_card && t.getTime() - Date.parse(row.arrived_at) < URGENT_KEEP_MS) {
          const target = row.answer_at ? row.answer_card : row.fallback_card;
          const code = target && !/^(failed|retired)\b/.test(target) ? target.replace(/^fyi\s+/, "") : undefined;
          const line = code ? await d.lineOf(n, code).catch(() => undefined) : undefined;
          const by = code && line ? KEPT_RE(code).exec(line)?.[1] : undefined;
          if (code && by && by.toLowerCase() === (d.ownerName ?? ownerName()).toLowerCase()) set(n.key, { kept_card: `his: ${code}`, kept_at: t.toISOString() });
          else if (code && line && by && !OWN_RETIRE.test(closingWords(line))) {
            const words = closingWords(line);
            const links = linksIn(words);
            const now = await pagesOf(links);
            const had = {
              ...(json<Record<string, string>>(row.answer_base) ?? {}),
              ...hadOf(row),
              ...(json<Record<string, string>>(row.answer_links) ?? {}),
            };
            // never the old page: a link whose page still shows what he had is left off the card
            const fresh = links.filter((u) => !(u in had && u in now && plain(had[u], 400) === plain(now[u], 400)));
            const pages = fresh.map((u) => pageChange(had[u], now[u])).filter(Boolean);
            const lead = /^(?:dropped|folded|closed|moot|a repeat)\b/i.test(words) ? undefined : plain(words.split(/(?<=[.!?])\s/)[0], 200).replace(/[.\s]+$/, "");
            const changed = pages.length
              ? pages.join("; ")
              : fresh.length < links.length
                ? "the team closed it, and its page still shows what you had; the team's words are below"
                : lead
                  ? `new answer, '${lead.replace(/'/g, "")}'`
                  : "the team closed it before you saw it; its answer is below";
            // the old page's address is taken out of the team's words too
            const said = links.filter((u) => !fresh.includes(u)).reduce((w, u) => w.split(u).join("the page you had"), words);
            const c = await d.card(n, keptQuestion(n, code, said, fresh, changed)).catch(
              (e) =>
                ({ error: (e as Error).message }) as {
                  code?: string;
                  error?: string;
                },
            );
            if (c.code) {
              set(n.key, {
                kept_card: c.code,
                kept_at: t.toISOString(),
                ...(Object.keys(now).length
                  ? {
                      answer_links: JSON.stringify({
                        ...(json<Record<string, string>>(row.answer_links) ?? {}),
                        ...now,
                      }),
                    }
                  : {}),
              });
              out.kept.push(n.key);
            }
            console.log(`urgent ask ${n.key}: ${code} was closed by ${by} before he saw it; open card ${c.code ?? c.error}`);
          }
        }
      }
      // 5. one card per subject : a newer answer card on the same subject supersedes the older open one
      await supersede(out.superseded);
    } finally {
      busy = false;
    }
    return out;
  }

  /** a note as the spine calls need it (its home milestone), from its log row. */
  const noteOf = (r: Row): UrgentNoteSeen => ({ key: r.key, milestoneId: r.milestone_id, team: "", file: r.file, about: r.about, body: "", status: "", at: r.arrived_at, ...(r.test ? { test: true } : {}) });
  async function supersede(done: string[]): Promise<void> {
    if (!d.lineOf) return;
    const since = new Date(now().getTime() - URGENT_KEEP_MS).toISOString();
    const rows = d.db.prepare("SELECT * FROM urgent_asks WHERE seeded = 0 AND superseded IS NULL AND arrived_at >= ?").all(since) as Row[];
    // the open answer cards, newest first, per team (a TEST card only ever meets TEST cards)
    const open: Array<{ row: Row; code: string; at: string; topic: string }> = [];
    for (const row of rows) {
      const c = answerCardOf(row);
      if (!c) continue;
      const line = await d.lineOf(noteOf(row), c.code).catch(() => undefined);
      if (!line || !/^\s*[-*]\s+\[ask\b/i.test(line)) continue;
      open.push({ row, ...c, topic: topicOf(row.about) });
    }
    open.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    const gone = new Set<string>();
    for (const newer of open) {
      if (gone.has(newer.row.key)) continue;
      for (const older of open) {
        if (older === newer || gone.has(older.row.key) || older.at > newer.at || (older.at === newer.at && older.code >= newer.code)) continue;
        if (older.row.milestone_id !== newer.row.milestone_id || older.row.test !== newer.row.test || older.code === newer.code) continue;
        const same =
          sameSubjectByRule({ file: older.row.file, about: older.topic }, { file: newer.row.file, about: newer.topic }) ||
          d.sameSubject?.(older.topic, newer.topic, { a: older.code, b: newer.code }) === "same";
        if (!same) continue;
        const r = (await d.retire(noteOf(older.row), older.code, supersededWhy(newer.code)).catch((e) => ({ status: "failed", reason: (e as Error).message }))) as { status?: string; reason?: string } | undefined;
        if (r && r.status && r.status !== "written") {
          console.log(`urgent ask ${older.row.key}: ${older.code} not superseded by ${newer.code} (${r.reason ?? r.status})`);
          continue;
        }
        set(older.row.key, { superseded: `${older.code} by ${newer.code} at ${now().toISOString()}` });
        gone.add(older.row.key);
        done.push(older.row.key);
        console.log(`urgent ask ${older.row.key}: ${older.code} superseded by ${newer.code} (same subject: ${older.topic.slice(0, 60)} / ${newer.topic.slice(0, 60)})`);
      }
    }
  }

  /** the log, newest first (GET /api/desk/urgent-asks): each step's time, card and WhatsApp receipt. */
  const list = (limit = 30) => d.db.prepare("SELECT * FROM urgent_asks WHERE seeded = 0 ORDER BY arrived_at DESC LIMIT ?").all(limit) as Row[];
  return { tick, list };
}
export type UrgentAskWatch = ReturnType<typeof createUrgentAskWatch>;

/** the text of an HTML fragment: tags out, entities read. */
const textOf = (h: string) =>
  h
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_m, x: string) => String.fromCodePoint(parseInt(x, 16)))
    .replace(/&#(\d+);/g, (_m, x: string) => String.fromCodePoint(Number(x)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

/** a result page's own one-line answer: the page shell's punchline, else its description, else its first paragraph. */
export function pageAnswer(html: string): string | undefined {
  const punch = /<p\b[^>]*class="[^"]*\bps-punch\b[^"]*"[^>]*>([\s\S]*?)<\/p>/i.exec(html)?.[1];
  const desc = /<meta\b[^>]*name="description"[^>]*content="([^"]*)"/i.exec(html)?.[1] ?? /<meta\b[^>]*property="og:description"[^>]*content="([^"]*)"/i.exec(html)?.[1];
  const body = html.slice(Math.max(0, html.search(/<body\b/i)));
  const para = [...body.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map((m) => textOf(m[1])).find((t) => t.length >= 30);
  const t = textOf(punch ?? "") || textOf(desc ?? "") || para;
  return t ? plain(t, 400) : undefined;
}
