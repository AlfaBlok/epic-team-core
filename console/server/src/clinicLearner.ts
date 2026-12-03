import crypto from "node:crypto";
import type { DB } from "./db.js";
import type { Clinic } from "./clinicDemo.js";
import { learnText } from "./clinicLearn.js";
import { PROMPT_LINES, readLearnings, voiceAgentSlug } from "./learnings.js";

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

export type EventKind = "feedback.given" | "learner.woke" | "learning.proposed" | "learning.skipped" | "learning.approved" | "learning.rejected" | "call.context" | "call.live";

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
];

/** the learner's checks on one sentence: what stops it, and which part of her context it touches. */
export function learnerChecks(c: Clinic, text: string, known: string[], pending: string[]): { stop?: string; checks: LearnerCheck[] } {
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
  bookings: { kind: string; date?: string; time?: string }[];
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
  return out;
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
    const { stop, checks } = learnerChecks(c, text, known, d.pendingTexts(c.slug));
    if (stop) return skip(stop, checks);
    const pid = d.propose(c, r.call_id, text, { feedback: id, checks });
    db.prepare("UPDATE clinic_feedback SET state = 'proposed', proposal = ? WHERE id = ?").run(pid, id);
    event(r.slug, "learning.proposed", id, { proposal: pid, text, checks });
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
