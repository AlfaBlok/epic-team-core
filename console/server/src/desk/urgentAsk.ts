import type { DB } from "../db.js";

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
export const topicOf = (about: string) =>
  plain(about.replace(/^\s*(?:(?:re|urgent|test)\b[\s:.,!-]*)+/i, ""), 200).replace(/[.\s]+$/, "") || "your urgent ask";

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
export function hisWordsOf(n: Pick<UrgentNoteSeen, "body" | "source">): { quote?: string; source?: string } {
  const m = QUOTE_RE.exec(n.body);
  let quote = m ? plain(m[1] ?? m[2], 100_000).replace(/["“”]/g, "'") : undefined;
  if (quote && quote.length > URGENT_QUOTE_MAX) quote = `${quote.slice(0, URGENT_QUOTE_MAX - 1).replace(/\s+\S*$/, "")}…`;
  const source = SOURCE_RE.exec(n.body)?.[0] ?? (n.source ? SOURCE_RE.exec(n.source)?.[0] ?? plain(n.source, 120) : undefined);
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

export function ackQuestion(n: UrgentNoteSeen, arrivedAt: string): string {
  return (
    `Urgent. ${testLead(!!n.test)}Your urgent ask reached ${n.team} at ${hhmm(arrivedAt)}: ${topicOf(n.about)}.${yourWords(n)} ` +
    `Its manager works on it now, and the answer comes here and on WhatsApp. If it cannot answer within 10 minutes, the desk answers you itself.` +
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
    ` — label: urgent — about: ${topicOf(n.about)} — ${OPTIONS} — context: his urgent ask, desk note ${n.file}`
  );
}
export const fallbackText = (n: UrgentNoteSeen, why: string, rescued?: string) =>
  `${topicOf(n.about)}\n${n.team} could not answer in time (${plain(why, 160)}), so the desk answers itself. What we have now: ${whatWeHave(n.body)}\n` +
  (rescued ? `${rescued} is answering it in full now.` : `The desk tells you when it is answered.`);

export function answerQuestion(n: UrgentNoteSeen, answer: string): string {
  return (
    `Urgent. ${testLead(!!n.test)}The answer to your urgent ask: ${topicOf(n.about)}.${yourWords(n)} ${plain(answer)}` +
    ` — label: urgent — about: ${topicOf(n.about)} — ${OPTIONS} — context: his urgent ask answered, desk note ${n.file}`
  );
}
export const answerText = (n: UrgentNoteSeen, answer: string) => `Answer: ${topicOf(n.about)}\n${plain(answer, 3000)}`;

/** a card of this watch still open (not failed to write, not taken out already). */
const live = (code: string | null) => !!code && !/^(failed|retired)\b/.test(code);
/** the receipt or the error, as the log keeps it. */
const said = (r: { ok: boolean; receipt?: string; error?: string }) => (r.ok ? r.receipt ?? "sent" : `failed: ${r.error ?? "unknown"}`);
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

  async function tick(): Promise<{ acked: string[]; fellBack: string[]; answered: string[]; seeded: string[]; retried: string[] }> {
    const out = { acked: [] as string[], fellBack: [] as string[], answered: [] as string[], seeded: [] as string[], retried: [] as string[] };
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
          d.db
            .prepare("INSERT INTO urgent_asks (key, milestone_id, file, about, arrived_at, test, seeded) VALUES (?, ?, ?, ?, ?, ?, ?)")
            .run(n.key, n.milestoneId, n.file, n.about, n.at, n.test ? 1 : 0, seeded);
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
            const f: Partial<Row> = { retries: (row.retries ?? 0) + 1, retry_at: new Date(t.getTime() + retryGap((row.retries ?? 0) + 1)).toISOString() };
            if (cardFailed(row[cardKey])) {
              const q =
                step === "answer"
                  ? answerQuestion(n, d.answerOf?.(n) ?? n.answered ?? "It was answered; the answer is in its team's inbox.")
                  : step === "fallback"
                    ? fallbackQuestion(n, row.fallback_why ?? "no answer in 10 minutes", row.rescue && !/^none\b/.test(row.rescue) ? "the home Delivery Manager" : undefined)
                    : ackQuestion(n, row.arrived_at);
              const c = await d.card(n, q).catch((e) => ({ error: (e as Error).message }) as { code?: string; error?: string });
              f[cardKey] = c.code ?? `failed: ${c.error ?? "unknown"}`;
              if (c.code)
                for (const [k, old] of [["ack_card", row.ack_card], ["fallback_card", row.fallback_card]] as const)
                  if (k !== cardKey && live(old)) {
                    await d.retire(n, old!, `${step === "answer" ? "answered" : "the desk answered itself"} in ${c.code}`).catch(() => undefined);
                    f[k] = `retired ${old}`;
                  }
            }
            if (waFailed(row[waKey])) {
              const text =
                step === "answer"
                  ? answerText(n, d.answerOf?.(n) ?? n.answered ?? "It was answered; the answer is in its team's inbox.")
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
          const c = await d.card(n, ackQuestion(n, row.arrived_at)).catch((e) => ({ error: (e as Error).message }) as { code?: string; error?: string });
          const w = await d.whatsapp(`urgent-ask:${n.key}:received`, ackText(n, row.arrived_at), !!n.test).catch((e) => ({ ok: false, error: (e as Error).message }));
          set(n.key, { ack_at: t.toISOString(), retries: 0, retry_at: null, ack_card: c.code ?? `failed: ${c.error ?? "unknown"}`, ack_wa: said(w) });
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
            const r = n.test ? { why: "a TEST wakes no one" } : ((await d.rescue?.(n, fallbackText(n, why)).catch((e) => ({ why: (e as Error).message }))) ?? { why: "no rescue" });
            const rescued = r.run ? `the home Delivery Manager` : undefined;
            const c = await d.card(n, fallbackQuestion(n, why, rescued)).catch((e) => ({ error: (e as Error).message }) as { code?: string; error?: string });
            const w = await d.whatsapp(`urgent-ask:${n.key}:desk-answer`, fallbackText(n, why, rescued), !!n.test).catch((e) => ({ ok: false, error: (e as Error).message }));
            set(n.key, { fallback_at: t.toISOString(), retries: 0, retry_at: null, fallback_why: why, fallback_card: c.code ?? `failed: ${c.error ?? "unknown"}`, fallback_wa: said(w), rescue: r.run ?? `none: ${r.why ?? "unknown"}` });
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
        if (!open && !row.answer_at) {
          const answer = d.answerOf?.(n) ?? n.answered ?? "It was answered; the answer is in its team's inbox.";
          const c = await d.card(n, answerQuestion(n, answer)).catch((e) => ({ error: (e as Error).message }) as { code?: string; error?: string });
          const w = await d.whatsapp(`urgent-ask:${n.key}:answer`, answerText(n, answer), !!n.test).catch((e) => ({ ok: false, error: (e as Error).message }));
          set(n.key, { answer_at: t.toISOString(), retries: 0, retry_at: null, answer_card: c.code ?? `failed: ${c.error ?? "unknown"}`, answer_wa: said(w) });
          for (const old of [row.ack_card, row.fallback_card])
            if (c.code && live(old)) await d.retire(n, old!, `answered in ${c.code}`).catch(() => undefined);
          out.answered.push(n.key);
          console.log(`urgent ask ${n.key}: answered, card ${c.code ?? c.error}, WhatsApp ${said(w)}`);
        }
      }
    } finally {
      busy = false;
    }
    return out;
  }

  /** the log, newest first (GET /api/desk/urgent-asks): each step's time, card and WhatsApp receipt. */
  const list = (limit = 30) => d.db.prepare("SELECT * FROM urgent_asks WHERE seeded = 0 ORDER BY arrived_at DESC LIMIT ?").all(limit) as Row[];
  return { tick, list };
}
export type UrgentAskWatch = ReturnType<typeof createUrgentAskWatch>;
