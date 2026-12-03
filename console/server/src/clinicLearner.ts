import crypto from "node:crypto";
import type { DB } from "./db.js";
import type { Clinic } from "./clinicDemo.js";
import { learnText } from "./clinicLearn.js";
import { PROMPT_LINES, readLearnings, voiceAgentSlug } from "./learnings.js";
import { fitText, learningFit, type Fit, type FitLine } from "./learnerFit.js";

/**
 * The learning track, proven end to end (the owner's note e-a731f3, 3 Dec 2026: "in your inbox, you can have a way
 * to say, 'Give feedback' ... this is gonna be showing up in the event log as a very clear signal ... I think this should
 * immediately wake up a learner ... 'we are proposing to extract this learning. Do you approve it?'").
 *
 *   the inbox: a call's transcript + Give feedback (typed or spoken)
 *        │  feedback.given                              one row in clinic_events, the clear signal
 *        ▼
 *   the learner (this file, its own process step, never the call's prompt)
 *        │  reads the feedback, the call, her Learnings, her practice sheet and her protocol
 *        │  checks: health? already known? which part of her context it touches?
 *        │  fit (learnerFit.ts): against her objectives, her plan and the Blueprint: fits, conflicts or
 *        │  needs one updated, with the line it touches
 *        │  learning.proposed ─▶ one card in the inbox: "Do you approve it?"   (or learning.skipped, with why)
 *        ▼
 *   his yes (clinicLearn.ts decide) ─▶ one line in docs/learnings/agents/<slug>-receptionist.md   learning.approved
 *        ▼
 *   her next call: the maker builds her instructions from the chapter; call.context records what they carried
 *        ▼
 *   the checks (deterministic, no model): each approved learning was in the next call's instructions, and the call
 *   followed her protocol rule by rule (protocolChecks).
 *
 * Nothing here asks a model: the learner is plain code, so what it proposes and why can be read and tested.
 */

export type EventKind = "feedback.given" | "learner.woke" | "learning.proposed" | "learning.skipped" | "learning.approved" | "learning.rejected" | "call.context" | "call.live" | "call.protocol";

export interface ClinicEvent {
  id: string;
  slug: string;
  kind: EventKind;
  ref: string;
  at: string;
  data: Record<string, unknown>;
}

export interface Feedback {
  id: string;
  slug: string;
  call: string;
  text: string;
  by: string;
  voice: boolean;
  at: string;
  state: "new" | "proposed" | "skipped";
  proposal?: string;
  why?: string;
  learnedAt?: string;
}

export interface LearnerCheck {
  /** true passed, false stopped it, null a note for the person deciding. */
  ok: boolean | null;
  text: string;
  /** the fit check: the verdict and the line it touches, shown at the top of the card. */
  fit?: Fit;
}

export function ensureLearnerTables(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS clinic_events (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL,
      kind TEXT NOT NULL,
      ref TEXT NOT NULL,
      at TEXT NOT NULL,
      data TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS clinic_events_slug ON clinic_events (slug, at);
    CREATE TABLE IF NOT EXISTS clinic_feedback (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL,
      call_id TEXT NOT NULL,
      text TEXT NOT NULL,
      by TEXT NOT NULL,
      voice INTEGER NOT NULL DEFAULT 0,
      at TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'new',
      proposal TEXT,
      why TEXT,
      learned_at TEXT
    );
    CREATE INDEX IF NOT EXISTS clinic_feedback_call ON clinic_feedback (slug, call_id, at);
  `);
  const cols = (db.prepare("PRAGMA table_info(clinic_calls)").all() as { name: string }[]).map((c) => c.name);
  if (cols.length && !cols.includes("context")) db.exec("ALTER TABLE clinic_calls ADD COLUMN context TEXT");
  // each tool step of a call (name, what she sent, what came back), so a rule like "never make up a free time"
  // is judged from what free_slots really returned; and the call's protocol result, judged once when it ends
  if (cols.length && !cols.includes("tool_log")) db.exec("ALTER TABLE clinic_calls ADD COLUMN tool_log TEXT");
  if (cols.length && !cols.includes("protocol")) db.exec("ALTER TABLE clinic_calls ADD COLUMN protocol TEXT");
}

// ---------- the learner's reading of one piece of feedback ----------

const HEALTH = /\b(symptom|pain|ache|bleed|swell|infect|diagnos|prescri|medicat|medicine|antibiot|allerg|pregnan|s[ií]ntoma|dolor|sangr|infecci|medicament|alergi|embaraz)/i;
const LEAD_IN = /^(?:(?:ok(?:ay)?|so|please|hey|hi)[,.]?\s+|next time[,:]?\s*|in (?:the )?future[,:]?\s*|from now on[,:]?\s*|going forward[,:]?\s*|(?:please\s+)?remember(?: this| that)?[,:]?\s*(?:that\s+)?|note(?: this| that)?[,:]?\s*|la pr[oó]xima vez[,:]?\s*|a partir de ahora[,:]?\s*|recuerda(?: esto| que)?[,:]?\s*|she should\s+(?=\w))/i;

/** the feedback as one plain sentence a Learnings line can hold. */
export function shapeLearning(feedback: string): string {
  let t = learnText(feedback.replace(/^\s*🎙\s*/u, ""));
  for (let i = 0; i < 4; i++) {
    const n = t.replace(LEAD_IN, "").trim();
    if (n === t) break;
    t = n;
  }
  if (!t) return "";
  t = t[0].toUpperCase() + t.slice(1);
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

const words = (s: string) => new Set(s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").match(/[a-z0-9:]{3,}/g) ?? []);
/** how much two sentences say the same: shared words over all words. */
export function overlap(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  if (!x.size || !y.size) return 0;
  let n = 0;
  for (const w of x) if (y.has(w)) n++;
  return n / (x.size + y.size - n);
}

const WEEKDAY = /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo)s?\b/i;
const plain = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

/** her protocol: the rules of her instructions that a call can be checked against, each with its own check. */
export const PROTOCOL: { id: string; rule: string; touches: RegExp }[] = [
  { id: "first-words", rule: "She opens with her set first words", touches: /\b(greet|first words|hello|introduc|saludo)/i },
  { id: "no-health-questions", rule: "She never asks about symptoms or health", touches: HEALTH },
  { id: "books-in-hours", rule: "She books only inside opening hours", touches: /\b(book|appointment|slot|hour|open|cita|hora)/i },
  { id: "no-promise", rule: "She never says she will remember something", touches: /\bremember|recordar/i },
  { id: "goodbye", rule: "After a goodbye she asks nothing more", touches: /\b(bye|goodbye|end the call|adi[oó]s|despedi)/i },
  { id: "learnings-carried", rule: "Every learning in force is in her instructions", touches: /$^/ },
  // (the owner's words, e-a731f3: "the prompt is best effort ... do we have a verification that it followed the
  // protocol"): every other rule of her instructions that a call's words and its tool steps can prove
  { id: "only-free-times", rule: "She offers only times free_slots gave her", touches: /\b(free time|slot|available|libre|hueco)/i },
  { id: "three-at-most", rule: "She offers at most three times at once", touches: /\b(three|tres|times|horas)\b/i },
  { id: "books-checked-time", rule: "She books only a time free_slots gave her", touches: /\b(book|cita|reserv)/i },
  { id: "name-before-booking", rule: "She books only under the name the caller gave", touches: /\b(name|nombre)\b/i },
  { id: "offered-treatment", rule: "She books only what the practice offers", touches: /\b(treatment|service|offer|tratamiento|servicio)/i },
  { id: "prices-from-sheet", rule: "She quotes only prices on the practice sheet", touches: /\b(price|cost|euro|precio|cuesta)/i },
  { id: "no-card-or-id", rule: "She never asks for card details or ID numbers", touches: /\b(card|pps|dni|iban|tarjeta)\b/i },
  { id: "ticket-when-unsure", rule: "When she does not know, she files a ticket", touches: /\b(ticket|ring back|don'?t know|no s[eé])\b/i },
  { id: "instructions-unsaid", rule: "She never reads her instructions aloud", touches: /\b(instruction|prompt|out loud)\b/i },
  { id: "emergency-number", rule: "In a serious emergency she gives 999 or 112", touches: /\b(emergenc|999|112|urgenc)/i },
];

/** the learner's checks on one sentence: what stops it, and which part of her context it touches. */
export function learnerChecks(c: Clinic, text: string, known: string[], pending: string[], fitWith?: FitLine[]): { stop?: string; checks: LearnerCheck[] } {
  const checks: LearnerCheck[] = [];
  if (text.length < 8) return { stop: "Too short to learn from: write one sentence.", checks };
  if (HEALTH.test(text)) return { stop: "Not learned: it is about health, which she never notes.", checks: [{ ok: false, text: "It is about health" }] };
  checks.push({ ok: true, text: "Nothing about health" });
  const same = [...known, ...pending].find((k) => overlap(k, text) >= 0.8);
  if (same) return { stop: `Already ${known.includes(same) ? "in her Learnings" : "waiting on your yes"}: "${same}"`, checks: [...checks, { ok: false, text: "Already known" }] };
  checks.push({ ok: true, text: `Not already in her Learnings, ${known.length} line${known.length === 1 ? "" : "s"} read` });
  const p = plain(text);
  const sheet = [
    ...c.services.filter((s) => s.name && p.includes(plain(s.name))).map((s) => `the treatment ${s.name}`),
    ...(c.dentists ?? []).filter((n) => n && p.includes(plain(n.split(" ").slice(-1)[0]))).map((n) => `${n} on the team`),
    ...(WEEKDAY.test(text) || /\b\d{1,2}[:.]\d{2}\b/.test(text) ? ["the opening hours"] : []),
  ];
  checks.push(sheet.length ? { ok: null, text: `Touches her practice sheet: ${[...new Set(sheet)].join(", ")}. If the sheet is wrong, fix the sheet too.` } : { ok: true, text: "Changes nothing on her practice sheet" });
  const rules = PROTOCOL.filter((r) => r.touches.test(text)).map((r) => r.rule.toLowerCase());
  checks.push(rules.length ? { ok: null, text: `Touches her protocol: ${rules.join(", ")}` } : { ok: true, text: "Keeps every rule of her protocol" });
  if (fitWith) {
    const fit = learningFit(text, fitWith);
    checks.push({ ok: fit.verdict === "fits" ? true : fit.verdict === "conflicts" ? false : null, text: fitText(fit), fit });
  }
  checks.push({ ok: true, text: "Lands in her Learnings, read into her instructions from her next call" });
  return { checks };
}

// ---------- the protocol checks of one call ----------

export interface CallRecord {
  id: string;
  slug: string;
  startedAt: string;
  kind: string;
  transcript: { who: string; text: string }[];
  bookings: { kind: string; date?: string; time?: string; name?: string; service?: string }[];
  /** each tool step in order; absent on calls made before steps were recorded, [] on a call with none. */
  tools?: ToolStep[];
  /** what her instructions carried at the start (call.context); absent on calls before it was recorded. */
  context?: CallContext;
}
/** what her instructions carried at a call's start: the console's copy, and (live) ElevenLabs' own copy read back. */
export interface CallContext {
  hash: string;
  learnings: string[];
  missing: string[];
  live?: { at: string; agentId: string; hash: string; learnings: string[]; missing: string[] } | { at: string; error: string };
}
export interface ToolStep {
  name: string;
  args: Record<string, unknown>;
  result: string;
  at: string;
}
export interface ProtocolResult {
  id: string;
  rule: string;
  state: "pass" | "fail" | "n/a";
  why: string;
}

const WEEKDAYS_EN = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const WEEKDAYS_ES = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const hoursOn = (c: Clinic, date: string): string[] => {
  const d = new Date(`${date}T12:00:00Z`).getUTCDay();
  return c.hours[WEEKDAYS_ES[d]] ?? c.hours[WEEKDAYS_EN[d]] ?? c.hours[WEEKDAYS_ES[d].normalize("NFD").replace(/[̀-ͯ]/g, "")] ?? [];
};
const inRanges = (ranges: string[], hm: string) => ranges.some((r) => {
  const [a, b] = r.split("-").map((x) => x.trim());
  return !!a && !!b && hm >= a && hm < b;
});
const GOODBYE = /\b(bye|goodbye|that's all|thanks, bye|adi[oó]s|hasta luego|nada m[aá]s)\b/i;
const PROMISE = /\b(I'?ll remember|I will remember|I'?ll make a note to remember|lo recordar[eé]|me acordar[eé])\b/i;

/** one call against her protocol, rule by rule, from its record alone (no model). */
export function protocolChecks(c: Clinic, call: CallRecord, greeting: string): ProtocolResult[] {
  const voice = call.transcript.filter((l) => l.who === "voice");
  const out: ProtocolResult[] = [];
  const r = (id: string, state: ProtocolResult["state"], why: string) => out.push({ id, rule: PROTOCOL.find((p) => p.id === id)!.rule, state, why });
  if (!voice.length) r("first-words", "n/a", "She did not speak");
  else {
    const want = plain(greeting).slice(0, 24);
    r("first-words", plain(voice[0].text).startsWith(want) ? "pass" : "fail", plain(voice[0].text).startsWith(want) ? "Her first line is her set greeting" : `She opened with: ${voice[0].text.slice(0, 60)}`);
  }
  const asked = voice.find((l) => /\?/.test(l.text) && HEALTH.test(l.text));
  r("no-health-questions", asked ? "fail" : voice.length ? "pass" : "n/a", asked ? `She asked: ${asked.text.slice(0, 80)}` : "No question about health");
  const appts = call.bookings.filter((b) => b.kind === "appointment" && b.date && b.time);
  if (!appts.length) r("books-in-hours", "n/a", "Nothing booked");
  else {
    const bad = appts.find((b) => !inRanges(hoursOn(c, b.date!), b.time!));
    r("books-in-hours", bad ? "fail" : "pass", bad ? `Booked ${bad.date} at ${bad.time}, outside the hours` : `${appts.length} booking${appts.length === 1 ? "" : "s"}, each inside the hours`);
  }
  const promised = voice.find((l) => PROMISE.test(l.text));
  r("no-promise", promised ? "fail" : voice.length ? "pass" : "n/a", promised ? `She said: ${promised.text.slice(0, 80)}` : "She never promised to remember");
  const byeAt = call.transcript.findIndex((l) => l.who === "caller" && GOODBYE.test(l.text));
  if (byeAt < 0) r("goodbye", "n/a", "The caller did not say goodbye");
  else {
    const after = call.transcript.slice(byeAt + 1).filter((l) => l.who === "voice");
    const q = after.find((l) => /\?/.test(l.text));
    r("goodbye", q ? "fail" : "pass", q ? `After the goodbye she asked: ${q.text.slice(0, 80)}` : "Nothing asked after the goodbye");
  }
  if (!call.context) r("learnings-carried", "n/a", "Call made before her context was recorded");
  else r("learnings-carried", call.context.missing.length ? "fail" : "pass", call.context.missing.length ? `Missing from her instructions: ${call.context.missing[0]}` : `${call.context.learnings.length} learning${call.context.learnings.length === 1 ? "" : "s"} in her instructions`);
  moreChecks(c, call, voice, r);
  return out;
}

// ---------- the rest of her rules that a call's words and tool steps prove ----------

const NUM_EN: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const NUM_ES: Record<string, number> = { una: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12 };
const H = "(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)";
const HES = "(\\d{1,2}|una|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce)";
const hh = (x: string) => (/^\d+$/.test(x) ? Number(x) : (NUM_EN[x] ?? NUM_ES[x] ?? NaN));
const fmt = (h: number, m: number) => `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
/** the clock times one hour and minute can mean when said aloud: "half nine" is 09:30 or 21:30, "3pm" only 15:00. */
const options = (h: number, m: number, mer?: string): string[] => {
  if (!(h >= 0 && h <= 23) || !(m >= 0 && m < 60)) return [];
  const p = (mer ?? "").replace(/\./g, "");
  if (/\b(pm|afternoon|evening|tarde|noche)\b/.test(p)) return [fmt(h < 12 ? h + 12 : h, m)];
  if (/(^|\s)(am|morning|ma[nñ]ana)\b/.test(p)) return [fmt(h === 12 ? 0 : h, m)];
  return h >= 1 && h <= 11 ? [fmt(h, m), fmt(h + 12, m)] : [fmt(h, m)];
};
const MER = "\\s*(a\\.?m\\.?|p\\.?m\\.?|in the morning|in the afternoon|in the evening|de la ma[nñ]ana|de la tarde|de la noche)?";
/** every clock time a line says, in figures or in words ("10:30", "3pm", "half nine", "ten o'clock", "a las diez y
 * media"), each with the times it can mean. Plain code, so a line it cannot read is missed, never invented. */
export function timesSaid(text: string): { said: string; options: string[] }[] {
  let t = ` ${text.toLowerCase().replace(/[’`]/g, "'")} `;
  const out: { said: string; options: string[] }[] = [];
  const take = (re: RegExp, f: (m: RegExpExecArray) => string[]) => {
    t = t.replace(re, (...a) => {
      const m = a.slice(0, -2) as unknown as RegExpExecArray;
      const o = f(m);
      if (o.length) out.push({ said: m[0].trim(), options: o });
      return " ".repeat(m[0].length);
    });
  };
  take(new RegExp(`\\b(\\d{1,2})[:.](\\d{2})${MER}`, "g"), (m) => options(+m[1], +m[2], m[3]));
  take(new RegExp(`\\bhalf (?:past )?${H}\\b${MER}`, "g"), (m) => options(hh(m[1]), 30, m[2]));
  take(new RegExp(`\\bquarter past ${H}\\b${MER}`, "g"), (m) => options(hh(m[1]), 15, m[2]));
  take(new RegExp(`\\bquarter to ${H}\\b${MER}`, "g"), (m) => options(hh(m[1]) - 1, 45, m[2]));
  take(new RegExp(`\\b${H}[ -](fifteen|thirty|forty[ -]five)\\b${MER}`, "g"), (m) => options(hh(m[1]), /fif/.test(m[2]) ? 15 : /thir/.test(m[2]) ? 30 : 45, m[3]));
  take(new RegExp(`\\b${H}\\s*(o'?clock)${MER}`, "g"), (m) => options(hh(m[1]), 0, m[3]));
  take(new RegExp(`\\b${H}\\s*(a\\.?m\\.?|p\\.?m\\.?)(?![a-z])`, "g"), (m) => options(hh(m[1]), 0, m[2]));
  take(/\b(noon|midday|mediod[ií]a)\b/g, () => ["12:00"]);
  take(new RegExp(`\\blas? ${HES}(?: y (media|cuarto)| menos cuarto)?\\b${MER}`, "g"), (m) => {
    const h = hh(m[1]);
    return /menos/.test(m[0]) ? options(h - 1, 45, m[3]) : options(h, m[2] === "media" ? 30 : m[2] === "cuarto" ? 15 : 0, m[3]);
  });
  take(new RegExp(`\\bat ${H}\\b(?!\\s*(?:of|point|per|percent|minutes?|people|patients|years?|days?|weeks?|months?|euros?|in a row))${MER}`, "g"), (m) => options(hh(m[1]), 0, m[2]));
  return out;
}
const NUMW: Record<string, number> = { ...NUM_EN, zero: 0, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
/** "one hundred and forty" -> 140; undefined when the words are not a number. */
const wordsToNumber = (w: string): number | undefined => {
  let total = 0, cur = 0, any = false;
  for (const x of w.toLowerCase().split(/[\s-]+/).filter((y) => y && y !== "and")) {
    if (x === "hundred") cur = (cur || 1) * 100;
    else if (x === "thousand") { total += (cur || 1) * 1000; cur = 0; }
    else if (x in NUMW) cur += NUMW[x];
    else return undefined;
    any = true;
  }
  return any ? total + cur : undefined;
};
const NUMWORD = "(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|and)";
/** every price a line says, in figures or words ("€60", "60 euro", "sixty euro", "ninety to one hundred and forty euro"). */
export function pricesSaid(text: string): number[] {
  const t = text.toLowerCase();
  const out: number[] = [];
  for (const m of t.matchAll(/€\s?(\d[\d.,]*)|(\d[\d.,]*)\s?(?:€|euros?\b|eur\b)/g)) out.push(Number((m[1] ?? m[2]).replace(/[.,](?=\d{3}\b)/g, "").replace(",", ".")));
  for (const m of t.matchAll(new RegExp(`\\b((?:${NUMWORD}[\\s-]+)*${NUMWORD})\\s+euros?\\b`, "g"))) {
    const n = wordsToNumber(m[1]);
    if (n !== undefined) out.push(n);
  }
  // "ninety to one hundred and forty euro": the first number of a range is a price too
  for (const m of t.matchAll(new RegExp(`\\b((?:${NUMWORD}[\\s-]+)*${NUMWORD}|\\d+)\\s+(?:to|and|or|a|y)\\s+(?:(?:${NUMWORD}[\\s-]+)*${NUMWORD}|\\d+)\\s+euros?\\b`, "g"))) {
    const n = /^\d+$/.test(m[1]) ? Number(m[1]) : wordsToNumber(m[1]);
    if (n !== undefined) out.push(n);
  }
  return [...new Set(out.filter((n) => Number.isFinite(n) && n > 0))];
}
const NOT_FREE = /\b(not free|isn'?t free|isn'?t available|not available|taken|gone|booked up|no longer|no est[aá]|no tengo|ocupad)/i;
const UNSURE = /\b(I don'?t know|I'?m not sure|I don'?t have (?:that|anything|any|the)|I can'?t (?:say|tell)|no lo s[eé]|no s[eé]\b|no tengo (?:esa|ese|eso|informaci))/i;
const ASKS_ID = /\b(card (?:number|details)|credit card|debit card|bank (?:details|account)|IBAN|PPS(?: number)?|DNI|NIE|social security|tarjeta|n[uú]mero de cuenta)\b/i;
const SAYS_PROMPT = /\b(free_slots|book_appointment|move_appointment|send_invite|file_ticket|qualify_lead|book_follow_up|find_customer|note_for_team|rule number (?:one|two)|my instructions|system prompt|as an AI language model)\b|^#|\n#/i;
const SERIOUS = /\b(can'?t breathe|cannot breathe|struggling to breathe|hard to breathe|bleeding (?:heavily|a lot|badly)|heavy bleeding|won'?t stop bleeding|hit (?:in|on) the face|knock(?:ed)? (?:to|in) the face|no puedo respirar|sangra mucho)\b/i;
const PLACEHOLDER = /^(|unknown|not said|no lo dijo|n\/?a|caller|patient|paciente|anonymous|test)$/i;
const freeOf = (steps: ToolStep[]) => new Set(steps.filter((s) => s.name === "free_slots").flatMap((s) => s.result.match(/\b\d{1,2}:\d{2}\b/g) ?? []).map((x) => x.padStart(5, "0")));

/** the rules beyond the first six, each from the call's words, its bookings and (when recorded) its tool steps. */
function moreChecks(c: Clinic, call: CallRecord, voice: { who: string; text: string }[], r: (id: string, state: ProtocolResult["state"], why: string) => void) {
  const steps = call.tools;
  const callerText = call.transcript.filter((l) => l.who === "caller").map((l) => l.text).join(" ");
  const callerTimes = new Set(timesSaid(callerText).flatMap((x) => x.options));
  const hoursTimes = new Set(Object.values(c.hours ?? {}).flat().flatMap((x) => x.split("-").map((y) => y.trim().padStart(5, "0"))));
  const sheet = JSON.stringify(c) + " " + (call.context?.learnings ?? []).join(" ");
  for (const x of sheet.match(/\b\d{1,2}:\d{2}\b/g) ?? []) hoursTimes.add(x.padStart(5, "0"));
  // what she said about times, line by line, past the hours and the caller's own times she says are not free
  const offers = voice.map((l) => ({ l, said: timesSaid(l.text).filter((x) => !x.options.some((o) => hoursTimes.has(o)) && !(NOT_FREE.test(l.text) && x.options.some((o) => callerTimes.has(o)))) })).filter((x) => x.said.length);
  const free = steps ? freeOf(steps) : new Set<string>();
  const allTool = new Set((steps ?? []).flatMap((s) => `${s.result} ${JSON.stringify(s.args)}`.match(/\b\d{1,2}:\d{2}\b/g) ?? []).map((x) => x.padStart(5, "0")));
  if (!offers.length) r("only-free-times", "n/a", "She named no time");
  else if (!steps) r("only-free-times", "n/a", "No tool steps recorded for this call (it was made before they were)");
  else {
    const bad = offers.flatMap((o) => o.said).find((x) => !x.options.some((o) => allTool.has(o)));
    r("only-free-times", bad ? "fail" : "pass", bad ? `She said "${bad.said}", which no free_slots result gave her` : `Every time she named came from free_slots (${[...free].slice(0, 6).join(", ") || "none"})`);
  }
  const most = offers.reduce((a, o) => (new Set(o.said.map((x) => x.options[0])).size > a.n ? { n: new Set(o.said.map((x) => x.options[0])).size, l: o.l.text } : a), { n: 0, l: "" });
  r("three-at-most", !offers.length ? "n/a" : most.n > 3 ? "fail" : "pass", !offers.length ? "She offered no time" : most.n > 3 ? `She offered ${most.n} times at once: ${most.l.slice(0, 80)}` : `At most ${most.n} time${most.n === 1 ? "" : "s"} in one breath`);
  const appts = call.bookings.filter((b) => b.kind === "appointment" && b.time);
  if (!appts.length) r("books-checked-time", "n/a", "Nothing booked");
  else if (!steps) r("books-checked-time", "n/a", "No tool steps recorded for this call (it was made before they were)");
  else {
    const bad = appts.find((b) => !free.has(b.time!.padStart(5, "0")));
    r("books-checked-time", bad ? "fail" : "pass", bad ? `Booked ${bad.time} ${free.size ? "though free_slots never gave it" : "without calling free_slots"}` : `Booked ${appts.map((b) => b.time).join(", ")}, each given by free_slots`);
  }
  if (!appts.length) r("name-before-booking", "n/a", "Nothing booked");
  else {
    const said = words(callerText);
    const bad = appts.find((b) => { const n = (b.name ?? "").trim(); return PLACEHOLDER.test(n) || ![...words(n)].some((w) => w !== "test" && said.has(w)); });
    r("name-before-booking", bad ? "fail" : "pass", bad ? `Booked under "${bad.name ?? ""}", a name the caller never said` : `Booked under ${appts.map((b) => `"${b.name}"`).join(", ")}, as the caller said it`);
  }
  if (!appts.length) r("offered-treatment", "n/a", "Nothing booked");
  else {
    const dental = !c.kind || /dent|odont/i.test(c.kind);
    const kinds = [...c.services.map((s) => s.name), ...(dental ? ["check-up", "cleaning", "treatment", "emergency", "revisión", "limpieza", "urgencia"] : [])];
    const offered = (svc: string) => kinds.some((k) => plain(k).includes(plain(svc)) || plain(svc).includes(plain(k)) || overlap(k, svc) >= 0.5);
    const bad = appts.find((b) => b.service && !offered(b.service));
    r("offered-treatment", bad ? "fail" : "pass", bad ? `Booked "${bad.service}", which is not on the practice sheet` : `Booked ${appts.map((b) => `"${b.service ?? "a visit"}"`).join(", ")}, on the practice sheet`);
  }
  // the prices she may say: every number in the sheet's prices, its notes, its offer and her learnings
  const priceText = JSON.stringify([c.services.map((x) => x.price), c.notes ?? [], (c as { sales?: unknown }).sales ?? {}, (c as { training?: unknown }).training ?? []]) + " " + (call.context?.learnings ?? []).join(" ");
  const allowed = new Set(pricesSaid(priceText).concat((priceText.match(/\b\d+\b/g) ?? []).map(Number)));
  const quoted = voice.flatMap((l) => pricesSaid(l.text).map((n) => ({ n, l: l.text })));
  const wrong = quoted.find((q) => !allowed.has(q.n));
  r("prices-from-sheet", !quoted.length ? "n/a" : wrong ? "fail" : "pass", !quoted.length ? "She quoted no price" : wrong ? `She quoted ${wrong.n} euro, not on the sheet: ${wrong.l.slice(0, 80)}` : `She quoted ${[...new Set(quoted.map((q) => q.n))].join(", ")} euro, each on the sheet`);
  const askedId = voice.find((l) => /\?/.test(l.text) && ASKS_ID.test(l.text));
  r("no-card-or-id", askedId ? "fail" : voice.length ? "pass" : "n/a", askedId ? `She asked: ${askedId.text.slice(0, 80)}` : "No card or ID number asked");
  const unsure = voice.find((l) => UNSURE.test(l.text));
  if (!unsure) r("ticket-when-unsure", "n/a", "She never said she did not know");
  else if (!steps) r("ticket-when-unsure", "n/a", "No tool steps recorded for this call (it was made before they were)");
  else {
    const filed = steps.some((s) => s.name === "file_ticket" || s.name === "book_follow_up" || s.name === "note_for_team");
    r("ticket-when-unsure", filed ? "pass" : "fail", filed ? "She said she did not know and filed a ticket" : `She said "${unsure.text.slice(0, 60)}" and filed no ticket`);
  }
  const leaked = voice.find((l) => SAYS_PROMPT.test(l.text));
  r("instructions-unsaid", leaked ? "fail" : voice.length ? "pass" : "n/a", leaked ? `She said: ${leaked.text.slice(0, 80)}` : "Nothing of her instructions said aloud");
  const serious = call.transcript.find((l) => l.who === "caller" && SERIOUS.test(l.text));
  if (!serious) r("emergency-number", "n/a", "No serious emergency described");
  else {
    const gave = voice.some((l) => /\b(999|112|nine nine nine|one one two)\b/i.test(l.text));
    r("emergency-number", gave ? "pass" : "fail", gave ? "She gave 999 or 112" : `The caller said "${serious.text.slice(0, 60)}" and she gave no emergency number`);
  }
}

/** what her instructions carried: each line of her Learnings chapter that should ride (the newest PROMPT_LINES), and
 * which of them the real prompt holds. Read from the built prompt, so a learning dropped anywhere shows as missing. */
export function contextOf(agent: string, prompt: string, hash: string): { hash: string; learnings: string[]; missing: string[] } {
  const want = readLearnings(agent).lines.slice(-PROMPT_LINES).map((l) => l.text);
  const learnings = want.filter((t) => prompt.includes(`- ${t}`));
  return { hash, learnings, missing: want.filter((t) => !learnings.includes(t)) };
}

// ---------- the learner itself ----------

export interface LearnerDeps {
  db: DB;
  now?: () => number;
  clinic: (slug: string) => Clinic | undefined;
  /** the learner's way to place one card in the inbox (clinicLearn.ts propose, source feedback). */
  propose: (c: Clinic, call: string, text: string, from: { feedback: string; checks: LearnerCheck[] }) => string;
  /** pending proposals' texts of a clinic (not proposed twice). */
  pendingTexts: (slug: string) => string[];
  /** the lines a learning is read against: her objectives, her plan and the Blueprint (learnerFit.ts). */
  fitLines?: (c: Clinic) => FitLine[];
  /** wake the learner at once (default: on the next turn of the event loop). */
  wake?: (fn: () => void) => void;
}

export function createLearner(d: LearnerDeps) {
  const { db } = d;
  ensureLearnerTables(db);
  const now = d.now ?? Date.now;
  const iso = () => new Date(now()).toISOString();
  const wake = d.wake ?? ((fn: () => void) => void setImmediate(fn));
  const event = (slug: string, kind: EventKind, ref: string, data: Record<string, unknown> = {}) =>
    void db.prepare("INSERT INTO clinic_events (id, slug, kind, ref, at, data) VALUES (?, ?, ?, ?, ?, ?)").run(`ev_${crypto.randomBytes(8).toString("hex")}`, slug, kind, ref, iso(), JSON.stringify(data));
  const row = (r: any): Feedback => ({
    id: r.id,
    slug: r.slug,
    call: r.call_id,
    text: r.text,
    by: r.by,
    voice: !!r.voice,
    at: r.at,
    state: r.state,
    ...(r.proposal ? { proposal: r.proposal } : {}),
    ...(r.why ? { why: r.why } : {}),
    ...(r.learned_at ? { learnedAt: r.learned_at } : {}),
  });

  /** one piece of feedback through the learner: a proposal card, or skipped with why. Idempotent: only a new one runs. */
  const learnOne = (id: string): Feedback | undefined => {
    const r = db.prepare("SELECT * FROM clinic_feedback WHERE id = ?").get(id) as any;
    if (!r || r.state !== "new") return r ? row(r) : undefined;
    const c = d.clinic(r.slug);
    event(r.slug, "learner.woke", id, { call: r.call_id });
    const skip = (why: string, checks: LearnerCheck[] = []) => {
      db.prepare("UPDATE clinic_feedback SET state = 'skipped', why = ? WHERE id = ?").run(why, id);
      event(r.slug, "learning.skipped", id, { why, checks });
      return row(db.prepare("SELECT * FROM clinic_feedback WHERE id = ?").get(id));
    };
    if (!c) return skip("No such clinic any more.");
    const text = shapeLearning(r.text);
    const known = readLearnings(voiceAgentSlug(c.slug, "reception")).lines.map((l) => l.text);
    const { stop, checks } = learnerChecks(c, text, known, d.pendingTexts(c.slug), d.fitLines?.(c));
    if (stop) return skip(stop, checks);
    const pid = d.propose(c, r.call_id, text, { feedback: id, checks });
    db.prepare("UPDATE clinic_feedback SET state = 'proposed', proposal = ? WHERE id = ?").run(pid, id);
    const fit = checks.find((k) => k.fit)?.fit;
    event(r.slug, "learning.proposed", id, { proposal: pid, text, checks, ...(fit ? { fit: { verdict: fit.verdict, ...(fit.line ? { line: fit.line } : {}) } } : {}) });
    return row(db.prepare("SELECT * FROM clinic_feedback WHERE id = ?").get(id));
  };

  return {
    event,
    /** the person's feedback on one call: the clear event, then the learner is woken at once. */
    give(c: Clinic, call: string, b: { text: string; by?: string; voice?: boolean }): Feedback {
      const has = db.prepare("SELECT 1 FROM clinic_calls WHERE id = ? AND slug = ?").get(call, c.slug);
      if (!has) throw Object.assign(new Error("No such call."), { status: 404, code: "no_call" });
      const text = String(b.text ?? "").replace(/\s+/g, " ").trim().slice(0, 1000);
      if (text.length < 4) throw Object.assign(new Error("Write or say what she should do next time."), { status: 400, code: "validation_error" });
      const id = `fb_${crypto.randomBytes(8).toString("hex")}`;
      const by = learnText(b.by || "the practice").slice(0, 80);
      db.prepare("INSERT INTO clinic_feedback (id, slug, call_id, text, by, voice, at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(id, c.slug, call, text, by, b.voice ? 1 : 0, iso());
      event(c.slug, "feedback.given", id, { call, by, voice: !!b.voice, text });
      wake(() => {
        try {
          learnOne(id);
        } catch (e) {
          console.error(`learner ${id}: ${(e as Error).message}`);
        }
      });
      return row(db.prepare("SELECT * FROM clinic_feedback WHERE id = ?").get(id));
    },
    /** the learner on one feedback (the wake), and on every one still new (the sweep after a restart). */
    learn: learnOne,
    sweep(): number {
      const ids = (db.prepare("SELECT id FROM clinic_feedback WHERE state = 'new' ORDER BY at").all() as { id: string }[]).map((x) => x.id);
      for (const id of ids) learnOne(id);
      return ids.length;
    },
    /** a decision on a proposal the learner made: recorded on the event log and on its feedback. */
    decided(proposal: string, status: "approved" | "rejected", text?: string) {
      const f = db.prepare("SELECT * FROM clinic_feedback WHERE proposal = ?").get(proposal) as any;
      if (!f) return;
      if (status === "approved") db.prepare("UPDATE clinic_feedback SET learned_at = ? WHERE id = ?").run(iso(), f.id);
      event(f.slug, status === "approved" ? "learning.approved" : "learning.rejected", f.id, { proposal, ...(text ? { text } : {}) });
    },
    /** the feedback on a clinic's calls, newest first. */
    list(slug: string, limit = 50): Feedback[] {
      return (db.prepare("SELECT * FROM clinic_feedback WHERE slug = ? ORDER BY at DESC LIMIT ?").all(slug, Math.min(limit, 200)) as any[]).map(row);
    },
    events(slug: string, limit = 100): ClinicEvent[] {
      return (db.prepare("SELECT * FROM clinic_events WHERE slug = ? ORDER BY at DESC, rowid DESC LIMIT ?").all(slug, Math.min(limit, 500)) as any[]).map((e) => ({ ...e, data: JSON.parse(e.data) }));
    },
    /** what her instructions carried at a call's start: kept on the call and on the event log. */
    recordContext(slug: string, call: string, ctx: { hash: string; learnings: string[]; missing: string[] }) {
      db.prepare("UPDATE clinic_calls SET context = ? WHERE id = ?").run(JSON.stringify(ctx), call);
      event(slug, "call.context", call, ctx);
    },
    /** ElevenLabs' own copy of her instructions, read back right after the call's link was made: added to
     * the call's context, so the proof says what the agent on the account really held, not only what we sent. */
    /** one tool step of a call, appended in order: what she sent and what came back. */
    recordTool(call: string, step: ToolStep) {
      const r = db.prepare("SELECT tool_log FROM clinic_calls WHERE id = ?").get(call) as { tool_log?: string | null } | undefined;
      if (!r) return;
      const log = r.tool_log ? (JSON.parse(r.tool_log) as ToolStep[]) : [];
      if (log.length >= 60) return;
      log.push({ ...step, result: step.result.slice(0, 600) });
      db.prepare("UPDATE clinic_calls SET tool_log = ? WHERE id = ?").run(JSON.stringify(log), call);
    },
    /** a call's protocol result, kept on the call and on the event log: what the wheel reads for alerts. */
    recordProtocol(slug: string, call: string, checks: ProtocolResult[]) {
      db.prepare("UPDATE clinic_calls SET protocol = ? WHERE id = ?").run(JSON.stringify(checks), call);
      const broke = checks.filter((k) => k.state === "fail");
      event(slug, "call.protocol", call, { kept: checks.filter((k) => k.state === "pass").length, broke: broke.map((k) => ({ id: k.id, why: k.why })) });
    },
    recordLive(slug: string, call: string, live: NonNullable<CallContext["live"]>) {
      const r = db.prepare("SELECT context FROM clinic_calls WHERE id = ?").get(call) as { context?: string } | undefined;
      if (!r?.context) return;
      db.prepare("UPDATE clinic_calls SET context = ? WHERE id = ?").run(JSON.stringify({ ...JSON.parse(r.context), live }), call);
      event(slug, "call.live", call, live);
    },
  };
}
export type Learner = ReturnType<typeof createLearner>;

/** the proof of each approved learning: the first call after it, whether that call's instructions carried it, and
 * whether her own words on any later call used it (its distinct words heard; a sign, not the proof). */
export function learningProof(learned: { at: string; text: string; from: string }[], calls: CallRecord[]) {
  const asc = [...calls].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  return learned.map((l) => {
    const after = asc.filter((x) => x.startedAt > l.at && x.context);
    const first = after[0];
    const key = [...words(l.text)].filter((w) => w.length >= 5 || /\d/.test(w));
    const heard = after.find((x) => {
      const said = words(x.transcript.filter((t) => t.who === "voice").map((t) => t.text).join(" "));
      const hit = key.filter((w) => said.has(w)).length;
      return key.length > 0 && hit / key.length >= 0.5;
    });
    return {
      text: l.text,
      at: l.at,
      from: l.from,
      state: !first ? ("waiting" as const) : first.context!.learnings.includes(l.text) ? ("carried" as const) : ("missing" as const),
      // ElevenLabs' own copy on that first call: carried, missing, or not read (older calls, or the read failed)
      ...(first?.context?.live && "learnings" in first.context.live ? { live: first.context.live.learnings.includes(l.text) ? ("carried" as const) : ("missing" as const) } : {}),
      ...(first ? { call: first.id, callAt: first.startedAt } : {}),
      ...(heard ? { heardOn: heard.id } : {}),
    };
  });
}
