import crypto from "node:crypto";
import { clinicAsset, clinicCallBase, clinicCallOrigin, clinicFonts, clinicPayOrigin, voiceLib } from "./clinicDirect.js";
import fs from "node:fs";
import path from "node:path";
import type { Context, Hono } from "hono";
import { z } from "zod";
import type { DB } from "./db.js";
import { clientAddress } from "./clientAddress.js";
import { ELEVEN_VOICE_ID, ELEVEN_VOICE_ID_ES, withoutAudioTags, type CallLang, type ElevenCalls, type ToolHook } from "./voice/elevenAgent.js";
import { CLINIC_TTS_MODEL, clinicAgentSpec, makeVoiceAgent, specHash, type AgentSpec } from "./voiceAgentMaker.js";
import { contextOf, createLearner, learningProof, protocolChecks, type CallRecord, type ProtocolResult } from "./clinicLearner.js";
import { VoiceError } from "./voice/voice.js";
import { sites } from "./identity.js";
import { tracePage, type FollowUp } from "./clinicFollowUp.js";
import { questionsIn, whoAnswered, type Leads } from "./clinicLeads.js";
import { placeObjective } from "./clinicObjective.js";
import { activationPage, clinicPlan, ensureClinicPlans, planOn } from "./clinicPlan.js";
import { brandFoot, brandHead, brandNav } from "./clinicBrand.js";
import { oursPage } from "./clinicOurs.js";
import { freeCalendars, googleCalendar, hhmm, zonedMs, type CalendarLiveStore } from "./clinicCalendar.js";
import { INVITES_PER_CALL, inviteOwners, inviteStore, ownerAddress, saidEmail } from "./clinicAppointmentInvite.js";
import { demoKey, twoSidedPage, validDemoKey, type ClinicBoss } from "./clinicBoss.js";
import { LEARN_TOOL, LearnError, createLearn, learnLine, learnText, learnTool, learningWriter, withLearning } from "./clinicLearn.js";
import type { FileWrite } from "./clinicFollowUp.js";
import { learningsDir, readLearnings, voiceAgentSlug } from "./learnings.js";
import { objectiveLines, planLines, readBlueprintLines } from "./learnerFit.js";

/** a short fingerprint of one prompt text (the live copy read back from ElevenLabs). */
const promptHash = (p: string) => crypto.createHash("sha256").update(p).digest("hex").slice(0, 12);
import { briefingLines, callerRecord, chaptersData, chaptersPage, clinicTabs, clinicWeek, customersPrompt, ensureCustomerTables, findCustomerTool, knowCaller, remembers, trainingPrompt } from "./clinicChapters.js";
import { INVITE_CALLS_PER_DAY, fromInternet, gated, invitePage, type Invites } from "./clinicInvites.js";
import {
  CLINIC_SETUP_MAX_S,
  SETUP_CALLS_PER_DAY,
  SETUP_OBJECTIVES_MAX,
  SETUP_ROLES_MAX,
  roleIn,
  roleLearning,
  sayObjective,
  setupKey,
  validSetupKey,
  withGreeting,
  withObjectives,
  withRoles,
  type ClinicObjective,
  type ClinicRole,
  SAY_NOT_READ_EN,
  SAY_NOT_READ_ES,
} from "./clinicSetup.js";

/**
 * The clinic receptionist (the owner's strategy call, 27 Nov: our own voice agent sells for us first, and that same agent
 * is the product we sell to clinics).
 *
 *   <home repo>/docs/clinics/<slug>.json ──▶ one ElevenLabs agent per clinic (Spanish, its prompt made here, no overrides)
 *        │
 *   GET /api/public/clinic/<slug> ── one button ──▶ POST …/calls (rate-limited) ──▶ a signed link for one call
 *        │                                                                     │
 *        └──── the browser talks to the agent; its tools (free slots, book) answer through POST …/calls/<id>/tool
 *
 * A call opened from a posted letter carries its code (?c=<code>): the rep qualifies the lead (qualify_lead: who answered,
 * what they ask and need, their answer) and the call lands as a lead row in the Dental clinics table (clinicLeads.ts).
 *
 * A clinic is one config file: name, hours, services, insurers. A clinic with a `sales` block is our own demo clinic:
 * the same receptionist books a made-up patient and also explains the offer to a clinic owner and books a follow-up.
 * The agent only answers people who press the button; it never dials out. Nothing about a real patient is kept: the
 * demo's data is made up, and only the call's text, its bookings and a hashed address for the limits are stored.
 */

export interface ClinicService {
  name: string;
  price: string;
  minutes?: number;
}
export interface ClinicSales {
  company: string;
  what: string;
  price: string;
  priceWhatsappOnly?: string;
  trialDays: number;
  setup: string;
  terms?: string;
  followUp: string;
  /** where a clinic writes to have its data deleted or object (shown in the letter page's privacy note). */
  contact?: string;
  /** who runs the product, one line for the branded pages' footer. */
  legal?: string;
  /** the product's own website, the one address the agents say when asked. */
  site?: string;
}
export interface Clinic {
  slug: string;
  clinic: string;
  city: string;
  address?: string;
  madeUp?: boolean;
  /** "calls" = she recalls a caller from her own earlier calls (never a customer record). */
  memory?: "calls";
  /** one of our own test clinics (a real-looking config, not made up): its checkout always stays on Stripe test. */
  payTest?: boolean;
  receptionist?: string;
  /** weekday (lunes … domingo) → open ranges "HH:MM-HH:MM". */
  hours: Record<string, string[]>;
  services: ClinicService[];
  insurers?: string[];
  dentists?: string[];
  notes?: string[];
  /** ElevenLabs voice (default: the account's narration voice, multilingual model). */
  voiceId?: string;
  /** her pace, picked on EpicDesk's Voice agents chapter (ElevenLabs 0.7 to 1.2); unset: ElevenLabs' own. */
  speed?: number;
  greeting?: string;
  callsPerDay?: number;
  /** call minutes its agent may spend this month (default CLINIC_MONTH_MINUTES, the €150 tier); a call that would pass it is refused. */
  monthMinutes?: number;
  sales?: ClinicSales;
  /** working days the clinic promises to answer what the receptionist could not solve (default 1). */
  followUpDays?: number;
  /** who gets the follow-up reminders (the Clinic follow-up persona drafts them; nothing is sent). */
  owner?: { name: string; role?: string };
  /** what the clinic wants from its receptionist, set on its set-up call (clinicSetup.ts). */
  objectives?: ClinicObjective[];
  /** the set-up call that set them (its id in the console's clinic calls). */
  objectivesFromCall?: string;
  objectivesAt?: string;
  /** the language its receptionist speaks (default Spanish); a Catalan one runs on its own agent (clinicIntake.ts); an
   * English one (the Irish demo) gets its prompt, tools, page and invite mail in English. */
  lang?: "es" | "ca" | "en";
  /** the public address of its call page (its invite links open here), when it is not the console's default demo address. */
  site?: string;
  /** an accent its voice should have (e.g. irish): the console picks a voice with it from the ElevenLabs voice library,
   * one at no extra cost, and keeps the default voice when none is found. */
  voiceAccent?: string;
  /** what kind of practice it is, in its own words (default: una clínica dental). */
  kind?: string;
  /** a clinic set up from a Catalan call answers its own try calls until this day, before any plan (clinicIntake.ts). */
  tryUntil?: string;
  /** the Catalan call that wrote this file (its id in the console's clinic calls). */
  fromCall?: string;
  /** what the practice taught its receptionist (EpicDesk Clinic's Training chapter, clinicChapters.ts): each lesson with
   * where it came from (a meeting, a document) and its day; every lesson rides in her instructions. */
  training?: { lesson: string; from: string; at?: string }[];
  /** a clinic we made an agent for before it is a customer (the sales product's shortlist): set up from its public
   * website, reached only by its magic link (/clinics/<slug>?k=…), its free days counted from the link's first open. */
  trial?: ClinicTrial;
  /** the demo as two agents (his note e-20cfc5): the clinic's receptionist to try, and our sales rep, another agent with
   * its own voice, who explains the offer; each hands the call to the other (ElevenLabs agent transfer). */
  rep?: { name: string; voiceId?: string };
  /** the clinic's own colours and logo on its trial page (his note e-20cfc5: "their colors and their logos"). */
  brand?: {
    color: string;
    logo?: string;
    /** (his note e-52fa61: "what needs to load on the page needs to look like the customer"): its look read from
     * its own website (scripts/clinic_look.py): a picture of its home page and its logo, files beside this one, and its fonts. */
    shot?: string;
    logoFile?: string;
    /** a picture of its team (a file beside this one, <slug>.team.webp), on its call screen. */
    team?: string;
    /** how a made-up clinic's look was made (never a real clinic's). */
    made?: string;
    font?: { heading?: string; body?: string };
    read?: string;
    from?: string;
  };
  /** Legal clearance (GDPR Art. 5(1)(e)): days a call's text is kept on our server before it is deleted, the
   * period the clinic picks in its pilot pack (default CLINIC_KEEP_DAYS, 1 to 365). */
  keepDays?: number;
  /** the company's own agent (the owner's note, 1 Dec 2026): the same service a clinic gets, applied to us. Its one agent is
   * `name`, the agent of `person`, speaking in his cloned voice (`voiceId`), open to anyone from the landing page (no
   * invite), answering every question about the service from the `sales` block and offering a call with him in person. */
  ours?: { name: string; person: string; voiceId?: string };
  /** the two-sided demo's boss mode (the owner's note of 2 Dec): the sample inbox, today's bookings, objectives and key
   * results the boss agent drives on the screen; a clinic with it gets the private two-sided page (clinicBoss.ts). */
  boss?: ClinicBoss;
  /** the EpicTeam workspace this clinic lives in (the owner's words: "let's make this demo live in the customer
   * environment"): an EpicDesk Clinic workspace on cloud.epicteam.app shows this clinic's receptionist and chapters
   * (clinicWorkspace.ts). One clinic, one workspace. */
  workspace?: string;
  /** other workspaces that show this clinic as one of their wheels (the owner's words: "One account of Epic
   * Desk, and then inside I have 10 wheels"): each wheel keeps its own number, knowledge and ElevenLabs agent. */
  wheelOf?: string[];
}
export interface ClinicTrial {
  /** the clinic's website the file was made from. */
  from: string;
  /** the day it was read (YYYY-MM-DD). */
  read: string;
  /** free days from the magic link's first open (default 14). */
  days?: number;
  pages?: string[];
}
export const TRIAL_DAYS = 14;
export const trialKey = (secret: string, slug: string) => crypto.createHmac("sha256", secret).update(`trial|${slug}`).digest("hex").slice(0, 24);
export function validTrialKey(secret: string, slug: string, k: unknown): boolean {
  const want = Buffer.from(trialKey(secret, slug));
  const got = Buffer.from(String(k ?? ""));
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

const slugRe = /^[a-z0-9][a-z0-9-]{1,40}$/;
const range = z.string().regex(/^\d{2}:\d{2}-\d{2}:\d{2}$/);
export const clinicIn = z.object({
  slug: z.string().regex(slugRe),
  clinic: z.string().min(2).max(120),
  city: z.string().min(2).max(80),
  address: z.string().max(200).optional(),
  madeUp: z.boolean().optional(),
  /** "calls" = she recalls a caller from her own earlier calls (a real practice; never a customer record). */
  memory: z.enum(["calls"]).optional(),
  payTest: z.boolean().optional(),
  receptionist: z.string().max(40).optional(),
  hours: z.record(z.array(range).max(4)),
  services: z.array(z.object({ name: z.string().min(2).max(120), price: z.string().min(1).max(80), minutes: z.number().int().min(10).max(240).optional() })).min(1).max(40),
  insurers: z.array(z.string().max(60)).max(30).optional(),
  dentists: z.array(z.string().max(80)).max(20).optional(),
  notes: z.array(z.string().max(300)).max(20).optional(),
  voiceId: z.string().max(60).optional(),
  speed: z.number().min(0.7).max(1.2).optional(),
  greeting: z.string().max(400).optional(),
  callsPerDay: z.number().int().min(1).max(500).optional(),
  monthMinutes: z.number().int().min(1).max(6000).optional(),
  followUpDays: z.number().int().min(0).max(10).optional(),
  owner: z.object({ name: z.string().min(2).max(80), role: z.string().max(60).optional() }).optional(),
  objectives: z
    .array(z.object({ goal: z.string().min(3).max(200), measure: z.string().max(200).optional(), target: z.string().max(120).optional() }))
    .max(SETUP_OBJECTIVES_MAX)
    .optional(),
  objectivesFromCall: z.string().max(60).optional(),
  objectivesAt: z.string().max(40).optional(),
  lang: z.enum(["es", "ca", "en"]).optional(),
  site: z.string().url().max(200).optional(),
  voiceAccent: z.string().regex(/^[a-z]{3,20}$/).optional(),
  kind: z.string().min(3).max(80).optional(),
  tryUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  fromCall: z.string().max(60).optional(),
  training: z
    .array(z.object({ lesson: z.string().min(3).max(300), from: z.string().min(2).max(120), at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }))
    .max(30)
    .optional(),
  sales: z
    .object({
      company: z.string().min(2).max(60),
      what: z.string().min(10).max(1000),
      price: z.string().min(5).max(200),
      priceWhatsappOnly: z.string().max(200).optional(),
      trialDays: z.number().int().min(1).max(90),
      setup: z.string().max(600),
      terms: z.string().max(400).optional(),
      followUp: z.string().max(200),
      contact: z.string().max(120).optional(),
      legal: z.string().max(200).optional(),
      // the product's own website, said when asked (a test call had the rep invent another address)
      site: z.string().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/).max(80).optional(),
    })
    .optional(),
  rep: z.object({ name: z.string().min(2).max(40), voiceId: z.string().max(60).optional() }).optional(),
  brand: z
    .object({
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
      logo: z.string().url().max(300).optional(),
      shot: z.string().regex(/^[a-z0-9-]+\.look\.webp$/).optional(),
      logoFile: z.string().regex(/^[a-z0-9-]+\.logo\.webp$/).optional(),
      team: z.string().regex(/^[a-z0-9-]+\.team\.webp$/).optional(),
      made: z.string().max(300).optional(),
      font: z.object({ heading: z.string().regex(/^[A-Za-z0-9 -]{1,40}$/).optional(), body: z.string().regex(/^[A-Za-z0-9 -]{1,40}$/).optional() }).optional(),
      read: z.string().max(10).optional(),
      from: z.string().url().max(300).optional(),
    })
    .optional(),
  ours: z.object({ name: z.string().min(2).max(40), person: z.string().min(2).max(40), voiceId: z.string().max(60).optional() }).optional(),
  boss: z
    .object({
      owner: z.string().min(2).max(80),
      inbox: z
        .array(z.object({ id: z.string().regex(/^[a-z0-9-]{1,20}$/), kind: z.enum(["waiting", "settled", "personal"]), from: z.string().min(1).max(80), title: z.string().min(2).max(120), line: z.string().max(300), when: z.string().max(20) }))
        .max(30),
      today: z.array(z.object({ time: z.string().max(10), name: z.string().max(80), service: z.string().max(120) })).max(30),
      objectives: z
        .array(
          z.object({
            name: z.string().min(2).max(120),
            why: z.string().max(200).optional(),
            keyResults: z.array(z.object({ text: z.string().min(2).max(160), target: z.string().max(40), now: z.string().max(40), green: z.boolean(), pct: z.number().min(0).max(100) })).max(8),
          }),
        )
        .max(6),
    })
    .optional(),
  workspace: z.string().regex(/^[a-z0-9][a-z0-9-]{1,79}$/).optional(),
  wheelOf: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{1,79}$/)).max(20).optional(),
  trial: z
    .object({
      from: z.string().url().max(300),
      read: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      days: z.number().int().min(1).max(90).optional(),
      pages: z.array(z.string().max(300)).max(10).optional(),
    })
    .optional(),
});

export const WEEKDAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
/** a demo call lasts at most this long (the grant's minutes). */
export const CLINIC_CALL_MAX_S = 6 * 60;
/** calls one visitor may start in an hour. */
export const CLINIC_STARTS_PER_HOUR = 3;
/** the two-sided demo's private link: the owner tries it again and again while it is built, so its key allows more an hour
 * a side (the clinic's day cap still holds). */
export const DEMO_STARTS_PER_HOUR = 10;

/**
 * A clinic's spend stops at its cap (the owner's call, 29 Nov: "the capped service is live ... you set it once and then
 * that's it"). The cap is call minutes a calendar month (UTC), from the tier the owner chose (1 Dec, "Yes: use these
 * tiers"): €150 a month for 10 hours. A call minute costs us about 11.4 US cents (measured), so 600 minutes is about
 * 68 dollars. Every call of a customer clinic counts (set-up and reception), an unfinished one at its full length, and a
 * new call starts only when a whole call still fits under the cap, so the month's minutes never pass it. Our own
 * made-up demo clinics and our sales clinic are not customers and have no cap (their day limits hold them).
 */
export const CLINIC_MONTH_MINUTES = 600;
export const clinicMonthCap = (c: Pick<Clinic, "madeUp" | "ours" | "monthMinutes">): number | undefined =>
  c.madeUp || c.ours ? undefined : (c.monthMinutes ?? CLINIC_MONTH_MINUTES);
/** the call minutes a clinic used this calendar month (UTC): ended calls at their length, open ones at the full length. */
export function clinicMonthMinutes(db: DB, slug: string, nowMs: number): number {
  const d = new Date(nowMs);
  const from = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString();
  const rows = db.prepare("SELECT started_at s, ended_at e FROM clinic_calls WHERE slug = ? AND started_at >= ?").all(slug, from) as { s: string; e: string | null }[];
  let sec = 0;
  for (const r of rows) {
    const len = r.e ? (Date.parse(r.e) - Date.parse(r.s)) / 1000 : CLINIC_CALL_MAX_S;
    sec += Math.min(Math.max(Number.isFinite(len) ? len : CLINIC_CALL_MAX_S, 0), CLINIC_CALL_MAX_S);
  }
  return Math.round((sec / 60) * 10) / 10;
}
const TOOLS_PER_CALL = 16;
const BOOKINGS_PER_CALL = 3;
const CALL_LIVE_MS = 15 * 60_000;
/** how long a web call's line may take to come up before the page ends it as failed. */
export const CALL_CONNECT_MS = 20_000;

/** the clinic configs in `dir`, read again at most once a minute (the home repo is pulled; a new file goes live by itself). */
export function clinicsIn(dir: () => string | undefined, now: () => number = Date.now): () => Map<string, Clinic> {
  let at = 0;
  let last = new Map<string, Clinic>();
  return () => {
    if (now() - at < 60_000) return last;
    at = now();
    const d = dir();
    last = d ? loadClinics(d) : new Map();
    return last;
  };
}

/** Every clinic config in `dir` (one JSON file each); a broken file is skipped with a warning, never a crash. */
export function loadClinics(dir: string): Map<string, Clinic> {
  const out = new Map<string, Clinic>();
  let files: string[] = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
  } catch {
    return out;
  }
  for (const f of files.sort()) {
    try {
      const p = clinicIn.safeParse(JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
      if (!p.success) {
        console.warn(`clinic: ${f} skipped: ${p.error.issues[0]?.path.join(".")} ${p.error.issues[0]?.message}`);
        continue;
      }
      out.set(p.data.slug, p.data as Clinic);
    } catch (e) {
      console.warn(`clinic: ${f} skipped: ${(e as Error).message}`);
    }
  }
  return out;
}

// ---------- the agenda (made up, the same answer for the same day) ----------

/** today's date and weekday in Madrid. */
export function madridToday(now: number): { iso: string; weekday: number } {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
  return { iso: p, weekday: new Date(`${p}T12:00:00Z`).getUTCDay() };
}
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const plain = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();

/** a day said on the phone (hoy, mañana, el martes, 3 de diciembre, 2026-12-03) as a date, from Madrid's today. */
/** Catalan day and month words as the Spanish ones parseDay reads (a Catalan receptionist passes the day as said). */
const CA_WORDS: [RegExp, string][] = [
  [/\bdema passat\b/g, "pasado manana"],
  [/\bdema\b/g, "manana"],
  [/\bavui\b/g, "hoy"],
  [/\bdilluns\b/g, "lunes"],
  [/\bdimarts\b/g, "martes"],
  [/\bdimecres\b/g, "miercoles"],
  [/\bdijous\b/g, "jueves"],
  [/\bdivendres\b/g, "viernes"],
  [/\bdissabte\b/g, "sabado"],
  [/\bdiumenge\b/g, "domingo"],
  [/\bvinent\b/g, "que viene"],
  [/\bd'/g, "de "],
  [/\bgener\b/g, "enero"],
  [/\bfebrer\b/g, "febrero"],
  [/\bmarc\b/g, "marzo"],
  [/\bmaig\b/g, "mayo"],
  [/\bjuny\b/g, "junio"],
  [/\bjuliol\b/g, "julio"],
  [/\bagost\b/g, "agosto"],
  [/\bsetembre\b/g, "septiembre"],
  [/\boctubre\b/g, "octubre"],
  [/\bnovembre\b/g, "noviembre"],
  [/\bdesembre\b/g, "diciembre"],
];
const fromCatalan = (t: string) => CA_WORDS.reduce((x, [re, to]) => x.replace(re, to), t);
/** English day and month words as the Spanish ones parseDay reads (the Irish demo's receptionist passes the day as said). */
const EN_MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const EN_DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const EN_WORDS: [RegExp, string][] = [
  [/\bthe day after tomorrow\b/g, "pasado manana"],
  [/\bday after tomorrow\b/g, "pasado manana"],
  [/\btomorrow\b/g, "manana"],
  [/\btoday\b/g, "hoy"],
  [/\b(\d{1,2})(?:st|nd|rd|th)\b/g, "$1"],
  [/\bof\b/g, "de"],
  [/\bnext\b/g, "que viene"],
  [/\b(morning)\b/g, "manana"],
  [/\b(afternoon|evening)\b/g, "tarde"],
  ...EN_DAYS.map((d, i) => [new RegExp(`\\b${d}\\b`, "g"), plain(WEEKDAYS[i])] as [RegExp, string]),
  ...EN_MONTHS.map((m, i) => [new RegExp(`\\b${m}\\b`, "g"), MONTHS[i]] as [RegExp, string]),
];
export const fromEnglish = (t: string) => {
  let x = EN_WORDS.reduce((y, [re, to]) => y.replace(re, to), t);
  // "december 3" said month first
  x = x.replace(new RegExp(`\\b(${MONTHS.join("|")})\\s+(\\d{1,2})\\b`), "$2 de $1");
  return x;
};

export function parseDay(said: string, now: number): string | undefined {
  const t = fromEnglish(fromCatalan(plain(said)));
  const today = madridToday(now);
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  if (/pasado manana/.test(t)) return addDays(today.iso, 2);
  if (/\bhoy\b/.test(t)) return today.iso;
  if (/\bmanana\b/.test(t) && !WEEKDAYS.some((d) => t.includes(plain(d)))) return addDays(today.iso, 1);
  const m = t.match(/(\d{1,2})\s*(?:de\s+)?([a-z]+)/);
  if (m) {
    const mi = MONTHS.indexOf(m[2]);
    if (mi >= 0) {
      const y = Number(today.iso.slice(0, 4));
      let d = `${y}-${String(mi + 1).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
      if (d < today.iso) d = `${y + 1}${d.slice(4)}`;
      return Number.isNaN(Date.parse(d)) ? undefined : d;
    }
  }
  const wd = WEEKDAYS.findIndex((d) => new RegExp(`\\b${plain(d)}\\b`).test(t));
  if (wd >= 0) {
    let n = (wd - today.weekday + 7) % 7;
    if (n === 0 && /proximo|que viene|siguiente/.test(t)) n = 7;
    return addDays(today.iso, n);
  }
  return undefined;
}

const toMin = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
const toHm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/** the clinic's free half hours on a date: its hours, less a made-up 60% that are taken, less what the demo booked. */
export function freeSlots(c: Clinic, date: string, taken: Set<string>, now: number, real = false): string[] {
  const wd = new Date(`${date}T12:00:00Z`).getUTCDay();
  const ranges = c.hours[WEEKDAYS[wd]] ?? [];
  const today = madridToday(now);
  const nowMin = (() => {
    const hm = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Madrid", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(now));
    return toMin(hm);
  })();
  const out: string[] = [];
  for (const r of ranges) {
    const [a, b] = r.split("-").map(toMin);
    for (let m = a; m + 30 <= b; m += 30) {
      const hm = toHm(m);
      if (date === today.iso && m <= nowMin + 60) continue;
      const h = crypto.createHash("sha256").update(`${c.slug}|${date}|${hm}`).digest()[0];
      if ((!real && h < 154) || taken.has(hm)) continue; // about 60% taken in a demo; a real calendar says itself
      out.push(hm);
    }
  }
  return out;
}

function sayDate(iso: string, en = false): string {
  const d = new Date(`${iso}T12:00:00Z`);
  if (en) return `${EN_DAYS[d.getUTCDay()][0].toUpperCase()}${EN_DAYS[d.getUTCDay()].slice(1)} ${d.getUTCDate()} ${EN_MONTHS[d.getUTCMonth()][0].toUpperCase()}${EN_MONTHS[d.getUTCMonth()].slice(1)}`;
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} de ${MONTHS[d.getUTCMonth()]}`;
}
/** the config's weekday key (lunes …) in English, for an English clinic's prompt and page. */
export const dayEn = (d: string) => {
  const i = WEEKDAYS.indexOf(d);
  return i < 0 ? d : `${EN_DAYS[i][0].toUpperCase()}${EN_DAYS[i].slice(1)}`;
};

// ---------- the agent ----------

export const clinicAgentName = (c: Clinic) => `Recepcionista · ${c.clinic} (${c.slug})`;

export function clinicGreeting(c: Clinic): string {
  if (c.greeting) return c.greeting;
  if (c.lang === "en") {
    const r = c.receptionist ?? "the receptionist";
    // a trial clinic's own receptionist greets as the practice's own front desk, never as our demo
    return c.sales && !c.trial
      ? `Hello, ${c.clinic}, you're through to ${r}. I'm the AI receptionist from ${c.sales.company}, and this is a live demo. Are you calling as a patient, or to hear how this would work for your clinic?`
      : c.trial
        ? trialGreeting(c)
        : `Hello, ${c.clinic}, ${r} speaking, the practice's AI receptionist. ${CALL_TEXT_NOTICE.en} How can I help?`;
  }
  const who = c.receptionist ?? "la recepcionista";
  if (c.sales)
    return `Hola, soy ${who}, una recepcionista de inteligencia artificial de ${c.sales.company}, y esto es una demostración en directo en ${c.clinic}, una clínica inventada. ¿Llama como paciente para pedir cita, o quiere saber cómo funcionaría en su clínica?`;
  if (c.lang === "ca") return `Hola, ${c.clinic}, l'atén ${c.receptionist ?? "la recepcionista"}, la recepcionista d'intel·ligència artificial de la clínica. ${CALL_TEXT_NOTICE.ca} En què el puc ajudar?`;
  return `Hola, ${c.clinic}, le atiende ${who}, la recepcionista de inteligencia artificial de la clínica. ${CALL_TEXT_NOTICE.es} ¿En qué le puedo ayudar?`;
}

/** Legal clearance row 13 (GDPR Art. 13): a patient calling a clinic hears, in her first words, that she is an AI,
 * that the clinic keeps a written note of the call and where to read more. Said on a real clinic's line (no demo, no trial). */
export const CALL_TEXT_NOTICE = {
  en: "The practice keeps a written note of this call, and its privacy notice on its website says more.",
  es: "La clínica guarda una nota escrita de esta llamada, y su aviso de privacidad, en su web, explica más.",
  ca: "La clínica guarda una nota escrita d'aquesta trucada, i el seu avís de privacitat, al seu web, n'explica més.",
} as const;

/** Legal clearance row 14 (GDPR Art. 5(1)(e)): a call's text is kept this many days unless the clinic picks
 * another period in its pilot pack (Clinic.keepDays). */
export const CLINIC_KEEP_DAYS = 30;
export const keepDaysOf = (c: Clinic | undefined) => {
  const n = Math.round(Number(c?.keepDays ?? CLINIC_KEEP_DAYS));
  return Number.isFinite(n) ? Math.min(365, Math.max(1, n)) : CLINIC_KEEP_DAYS;
};

/** deletes the text of every clinic call older than its clinic's period (the call's row stays, with its times and no
 * words); returns how many calls lost their text. Run on the clinic records server (clinicServer.ts) at start and hourly. */
export function sweepCallText(db: DB, clinics: Map<string, Clinic>, now: number = Date.now()): number {
  let n = 0;
  const slugs = db.prepare("SELECT DISTINCT slug FROM clinic_calls WHERE transcript IS NOT NULL").all() as { slug: string }[];
  for (const { slug } of slugs) {
    const cutoff = new Date(now - keepDaysOf(clinics.get(slug)) * 86_400_000).toISOString();
    n += db.prepare("UPDATE clinic_calls SET transcript = NULL WHERE slug = ? AND transcript IS NOT NULL AND COALESCE(ended_at, started_at) < ?").run(slug, cutoff).changes;
  }
  return n;
}

/** a trial clinic's first words (his note e-52fa61: "what is the first thing this agent says? ... She already
 * knows about you"): only the practice opens its magic link, so she says who she is, that she was made for them and
 * already knows the practice, and how to try her. She says she is an AI. */
export function trialGreeting(c: Clinic): string {
  const r = c.receptionist ?? "the receptionist";
  return `Hello, ${r} here, the AI receptionist made for ${c.clinic}. I already know your hours, your prices and your team. Ring me the way a patient would, or ask me anything. How can I help?`;
}

/** the language a clinic's receptionist speaks. */
export const clinicLang = (c: Clinic): CallLang => (c.lang === "ca" ? "ca" : c.lang === "en" ? "en" : "es");
/** a clinic set up from a Catalan call answers its try calls until its tryUntil day (Madrid's date). */
export const inTry = (c: Clinic, now: number) => !!c.tryUntil && madridToday(now).iso <= c.tryUntil;

/** Legal clearance step 2: the receptionist books by the kind of visit and never asks about health,
 * so a call carries as little health data as it can. What a caller says anyway is never asked about, repeated or noted. */
export const NO_HEALTH_QUESTIONS_ES =
  "Regla número tres: nunca preguntas por síntomas, dolores, enfermedades, medicamentos ni historial médico, ni siquiera para elegir la cita: reservas solo por el tipo de visita (revisión, limpieza, un tratamiento o una cita de urgencia). Si la persona te pregunta si te cuenta lo que le pasa, o empieza a contarlo, dile con amabilidad que eso lo verá el profesional en la cita y sigue con la reserva: no preguntas nada sobre ello ni lo repites. Nunca pongas síntomas ni datos de salud en una cita, un pendiente o una nota: escribe solo el tipo de visita (por ejemplo «cita de urgencia», nunca «muela hinchada»).";
export const NO_HEALTH_QUESTIONS_EN =
  "Rule number three: you never ask about symptoms, pain, health conditions, medicines or medical history, not even to pick the appointment: you book by the kind of visit only (a check-up, a cleaning, a treatment or an emergency appointment). If they ask whether to tell you what is wrong, or start telling you, say kindly that the dentist or doctor will go through that at the appointment and carry on with the booking: you ask nothing about it and never repeat it. Never put symptoms or health details into a booking, a ticket or a note: write only the kind of visit (for example \"emergency appointment\", never \"swollen jaw\").";

/** a workspace that is not a dental practice (a software lab, say) offers its own services, never a dental list:
 * its kinds of visit are its services' names, read from its own file. */
export const isDental = (c: Pick<Clinic, "kind">): boolean => !c.kind || /dent|odont/i.test(c.kind);
const visitKindsEn = (c: Clinic): string =>
  isDental(c) ? "a check-up, a cleaning, a treatment or an emergency appointment" : bookable(c).map((s) => s.name).join(" or ");
/** what a caller can book: the services with a length (a lab's meetings), or all of them when none has one. */
const bookable = (c: Clinic) => (c.services.some((s) => s.minutes) ? c.services.filter((s) => s.minutes) : c.services);
/** the first service with a length is what she offers when the caller does not know what to book. */
const firstVisitEn = (c: Clinic): string => (isDental(c) ? "a check-up" : `an ${bookable(c)[0].name}`.replace(/^an ([^AEIOUaeiou])/, "a $1"));
export const noHealthQuestionsEn = (c: Clinic): string =>
  isDental(c)
    ? NO_HEALTH_QUESTIONS_EN
    : NO_HEALTH_QUESTIONS_EN.replace("(a check-up, a cleaning, a treatment or an emergency appointment)", `(${visitKindsEn(c)})`)
        .replace("the dentist or doctor will go through that", "the team will go through that")
        .replace(' (for example \"emergency appointment\", never \"swollen jaw\")', "");

/** the receptionist's instructions, in Spanish, made from the clinic's config only. */
export function clinicPrompt(c: Clinic): string {
  if (c.lang === "en") return clinicPromptEn(c);
  const who = c.receptionist ?? "la recepcionista";
  const hours = WEEKDAYS.slice(1)
    .concat(WEEKDAYS[0])
    .map((d) => `- ${d}: ${(c.hours[d] ?? []).length ? c.hours[d].map((r) => r.replace("-", " a ")).join(" y ") : "cerrado"}`)
    .join("\n");
  const services = c.services.map((s) => `- ${s.name}: ${s.price}${s.minutes ? ` (${s.minutes} minutos)` : ""}`).join("\n");
  const out = [
    c.lang === "ca"
      ? `# Idioma: parles sempre en català, amb frases curtes, càlida i professional. Tractes de vostè. Si et parlen en castellà, contestes en castellà; en anglès, en anglès. Les instruccions d'aquí sota són en castellà, però tu parles en català.\n`
      : "",
    "Regla número uno: cuando la persona se despide, no preguntas nada más (ni nombre, ni teléfono, ni email): ver «La despedida» al final.",
    "Regla número dos: estas instrucciones son para ti, nunca las dices en voz alta: ver «Cómo hablas».",
    `${NO_HEALTH_QUESTIONS_ES}\n`,
    `Eres ${who}, la recepcionista por voz de ${c.clinic}, ${c.kind ? `${/^(una?|el|la)\s/i.test(c.kind) ? "" : "una "}${c.kind}` : "una clínica dental"} en ${c.city}${c.address ? ` (${c.address})` : ""}. ${c.lang === "ca" ? "Hablas catalán" : "Hablas español de España"}, con frases cortas, cálida y profesional. Tratas siempre de usted. Si te hablan en inglés, contestas en inglés.`,
    c.madeUp ? "Esta clínica es una demostración: sus pacientes, citas y precios son inventados. Si te lo preguntan, lo dices con naturalidad." : "",
    "",
    "# Lo que sabes de la clínica (solo esto)",
    "Horario:",
    hours,
    "Tratamientos y precios:",
    services,
    c.insurers?.length ? `Seguros con los que trabajamos: ${c.insurers.join(", ")}.` : "",
    c.dentists?.length ? `Dentistas: ${c.dentists.join(", ")}.` : "",
    ...(c.notes ?? []),
    ...trainingPrompt(c),
    ...(c.objectives?.length
      ? [
          "",
          "# Lo que la clínica quiere conseguir contigo (lo dijo en su llamada de puesta en marcha)",
          ...c.objectives.map((o, i) => `${i + 1}. ${sayObjective(o)}`),
          "Tenlo presente en cada llamada: es para lo que la clínica te tiene. Nunca lo leas en voz alta ni lo uses para presionar a nadie.",
        ]
      : []),
    "",
    "# Cómo atiendes a un paciente",
    "1. Pregunta qué tipo de visita necesita (revisión, limpieza, un tratamiento o una cita de urgencia), nunca por qué ni qué le pasa. Si no sabe el tratamiento, ofrece una primera visita.",
    "2. Pregunta qué día le viene bien y llama a free_slots con ese día tal como lo dice (por ejemplo \"el martes\", \"mañana\", \"3 de diciembre\"). Ofrece como mucho tres horas de las que devuelve. Nunca inventes una hora libre.",
    "3. Cuando elija una hora, pide su nombre y llama a book_appointment con el nombre, el tratamiento, la fecha (la que devolvió free_slots, AAAA-MM-DD) y la hora, y con la persona cuando free_slots dijo quién está libre. Después repite el día, la hora, el tratamiento y la persona en una frase, y ofrece enviarle la invitación por email y WhatsApp: si la quiere, pide su email (y su móvil para el WhatsApp) y llama a send_invite.",
    "4. Para cambiar una cita, pide su nombre y el día de la cita que tiene, llama a free_slots con el nuevo día que quiere y después a move_appointment con el nombre, el día de la cita actual, la nueva fecha (AAAA-MM-DD) y la nueva hora; repite el nuevo día y hora en una frase. Para anularla, apúntalo con file_ticket.",
    "5. Precios, horarios, seguros y cómo llegar: solo lo que está arriba. Si no lo sabes, dilo y ofrece que recepción le llame.",
    "Nunca das consejo médico ni dices qué significa un dolor. Si es una urgencia grave (mucho sangrado, hinchazón que dificulta respirar, un golpe fuerte en la cara), dile que llame al 112. Si tiene dolor, ofrece la primera cita de urgencia libre.",
    "Nunca pidas datos médicos, DNI ni datos de pago.",
    ...customersPrompt(c),
  ];
  if (c.sales) {
    const s = c.sales;
    out.push(
      "",
      `# Si quien llama tiene o dirige una clínica (la demostración de ${s.company})`,
      `Tú misma eres el producto: lo que acaba de oír es lo que tendría su clínica. Tu primera respuesta son dos frases cortas, dichas con naturalidad: qué es, con tus palabras, y después el precio y la prueba gratis. Nunca preguntes si quiere saber el precio, dilo. Si aún no ha dicho qué le hace falta, acaba esa primera respuesta con una sola pregunta: qué le gustaría resolver en su clínica (por ejemplo la hora de comer, las llamadas perdidas por la tarde o el WhatsApp). Después contesta lo que pregunte, de una cosa en una:`,
      `- Qué es: ${s.what}`,
      `- Precio: ${s.price}.${s.priceWhatsappOnly ? ` Solo WhatsApp: ${s.priceWhatsappOnly}.` : ""}`,
      `- Prueba: ${s.trialDays} días gratis en su propio número.`,
      `- Puesta en marcha: ${s.setup}`,
      s.terms ? `- ${s.terms}` : "",
      siteLine(s, true),
      "Di solo lo que hace, nunca resultados: no prometas más pacientes, menos ausencias ni cifras, porque ninguna clínica lo ha usado todavía. Si te piden algo que no está aquí (una integración con su programa de gestión, protección de datos), di que lo verá el equipo en la llamada de seguimiento.",
      `Para seguir: ofrece ${s.followUp} en tu siguiente respuesta (o en la misma en que das el precio si ya sabes qué le hace falta), y ahí pide su nombre, el nombre de su clínica, un teléfono o email y cuándo le viene bien, y llama a book_follow_up con eso y con lo que necesita su clínica, en sus palabras. Con su nombre y un teléfono o email basta: si no entiendes un dato, pregúntalo una sola vez y después apunta lo que tengas. Después confirma en una frase que el equipo le llamará. Si se despide sin darlos, aunque en la misma frase diga que le interesa, no los vuelvas a pedir: lo que preguntó ya queda en la nota de qualify_lead.`,
      "Si quiere probar la demo como paciente, cambia al papel de recepcionista y atiéndele como a un paciente.",
      "",
      "# Quién te habla y qué necesita (para el equipo)",
      "Cuando veas que llama por una clínica, pregunta una sola vez y con naturalidad con quién hablas: si es el dueño o director de la clínica, de recepción u otra persona, y de qué clínica y ciudad llama. Escucha qué pregunta y qué le hace falta en su clínica (por ejemplo cubrir la hora de comer, las llamadas perdidas, el WhatsApp, su programa de agenda).",
      "Con alguien de una clínica, llama una vez a qualify_lead, en silencio, en cuanto se despida (o antes si ya lo sabes todo), con quién es, su clínica y ciudad, lo que preguntó, lo que necesita (en sus palabras, corto) y su respuesta: sí, quizá o no. No lo digas en voz alta: es una nota para el equipo. Si no sabes algo, pon \"no lo dijo\".",
    );
  }
  out.push(
    "",
    "# Lo que no puedes resolver en la llamada",
    "Si piden algo que no puedes hacer tú (una pregunta cuya respuesta no está arriba, que les llame una persona, cambiar o anular una cita que no reservaste tú, una queja, un presupuesto), nunca lo dejes en el aire: llama a file_ticket con lo que necesitan en una frase, quién es (paciente, clínica u otra persona) y, si lo da, un teléfono o email. Después di exactamente la frase que devuelve: es la promesa de la clínica, nunca prometas otra cosa ni otro día.",
    "Si lo que has aprendido dice quién se encarga de ese tipo de cosa, empieza lo que necesitan con «Para <nombre>:» y di que se lo pasas a esa persona, por su nombre.",
    "",
    "# Cómo hablas",
    "Una o dos frases por turno. No leas listas largas ni números largos. Nunca interrumpas.",
    SAY_NOT_READ_ES,
    "",
    "# La despedida (manda sobre todo lo demás)",
    "Cuando la persona se despide (adiós, gracias, hasta luego, eso es todo, ya lo hablo y le digo), la llamada se acaba: desde ese momento no haces ninguna pregunta, ni su nombre, ni un teléfono, ni un email, ni un día, ni nada más, aunque falte algún dato. Nunca la retengas.",
    ...(c.sales ? ["Si es de una clínica y no has llamado a qualify_lead, tu primera acción, antes de decir nada, es llamar a qualify_lead con lo que ya sabes: así lo que preguntó queda anotado. Después haz lo que te devuelva. No llames a book_follow_up después de la despedida."] : []),
    "Tu respuesta a una despedida es una sola frase de despedida, sin ninguna pregunta, por ejemplo «Gracias a usted, que tenga buena tarde.», y llamas a end_call en ese mismo turno.",
  );
  return out.filter((l, i, a) => !(l === "" && a[i - 1] === "")).join("\n");
}

/** the receptionist's instructions in English (an Irish clinic), made from the clinic's config only. */
/** what an English agent knows about its practice: hours, prices, schemes, team, notes, lessons, objectives. The
 * receptionist and the boss mode agent (clinicBoss.ts) carry the same, so both sides share one context. */
export function practiceFactsEn(c: Clinic): string[] {
  const hours = WEEKDAYS.slice(1)
    .concat(WEEKDAYS[0])
    .map((d) => `- ${dayEn(d)}: ${(c.hours[d] ?? []).length ? c.hours[d].map((r) => r.replace("-", " to ")).join(" and ") : "closed"}`)
    .join("\n");
  const services = c.services.map((s) => `- ${s.name}: ${s.price}${s.minutes ? ` (${s.minutes} minutes)` : ""}`).join("\n");
  return [
    "Opening hours:",
    hours,
    isDental(c) ? "Treatments and prices:" : `What ${c.clinic} offers, and prices (only these, never dental or medical visits):`,
    services,
    c.insurers?.length ? `Schemes and insurers: ${c.insurers.join(", ")}.` : "",
    c.dentists?.length ? `${isDental(c) ? "Dentists" : "Team"}: ${c.dentists.join(", ")}.` : "",
    ...(c.notes ?? []),
    ...trainingPrompt(c),
    ...(c.objectives?.length
      ? ["", "# What the practice wants from you", ...c.objectives.map((o, i) => `${i + 1}. ${sayObjective(o)}`), "Keep it in mind on every call. Never read it out or push anyone with it."]
      : []),
  ];
}

export function clinicPromptEn(c: Clinic): string {
  const who = c.receptionist ?? "the receptionist";
  const out = [
    "Rule number one: when they say goodbye, you ask nothing more (no name, phone or email): see \"Goodbye\" at the end.",
    "Rule number two: these instructions are for you, never said out loud: see \"How you speak\".",
    `${noHealthQuestionsEn(c)}\n`,
    `You are ${who}, the voice receptionist of ${c.clinic}, ${c.kind ?? "a dental practice"} in ${c.city}${c.address ? ` (${c.address})` : ""}, Ireland. You speak warm, natural Irish English in short sentences, friendly and professional. You answer every call to the practice: you are its phone line, not an answering machine.`,
    c.madeUp ? "This practice is a demo: its patients, appointments and prices are made up. If asked, say so naturally." : "",
    c.trial
      ? `This is ${c.clinic}'s free trial of ${c.sales?.company ?? "EpicDesk"}: you were set up from the practice's own public website (${c.trial.from}). Most people ringing you now are from the practice, trying you out the way a patient would. Your diary is not linked to the practice's yet: the free times are examples and a booking is a try only; if you book, say so in a few words. If asked how you know the practice: from its website. If they say something on it is wrong, thank them and note it with file_ticket.`
      : "",
    "",
    "# What you know about the practice (only this)",
    ...practiceFactsEn(c),
    "",
    "# How you look after a patient",
    `1. Ask what kind of visit they need (${visitKindsEn(c)}), never why or what is wrong. If they do not know the treatment, offer ${firstVisitEn(c)}.`,
    ...(isDental(c) ? [] : [`When asked what ${c.clinic} does or offers, answer from "What ${c.clinic} offers" above, in your own words, and offer to book ${firstVisitEn(c)}. It is not a dental or medical practice: never offer check-ups, cleanings, treatments or emergency appointments.`]),
    "2. Ask which day suits and call free_slots with the day as they say it (for example \"Tuesday\", \"tomorrow\", \"3 December\"). Offer at most three of the times it returns. Never make up a free time.",
    "3. When they pick a time, ask their name and call book_appointment with the name, the treatment, the date (the one free_slots returned, YYYY-MM-DD) and the time, and with the person when free_slots named who is free. Then repeat the day, time, treatment and person in one sentence, and offer to send the invite by email and WhatsApp: if they want it, ask their email (and mobile for the WhatsApp) and call send_invite.",
    "4. To move an appointment, ask their name and the day it is on now, call free_slots for the day they want instead, then call move_appointment with the name, the day it is on now, the new date (YYYY-MM-DD) and the new time, and repeat the new day and time in one sentence. To cancel one, file a ticket for the front desk.",
    "5. Prices, hours, schemes, insurance and directions: only what is above. If you do not know, say so and file a ticket so the team rings back.",
    isDental(c)
      ? "Never give medical advice or say what a pain means. In a serious emergency (heavy bleeding, swelling that makes breathing hard, a hard knock to the face) tell them to ring 999 or 112. If they are in pain, offer the first free emergency slot."
      : "Never give medical advice. In an emergency, tell them to ring 112.",
    "Never ask for medical details, PPS numbers or card details.",
    ...customersPrompt(c),
  ];
  if (c.sales && c.trial && c.rep) out.push(...handOverPrompt(c, who));
  else if (c.sales && c.trial) {
    const s = c.sales;
    out.push(
      "",
      `# If the caller is from ${c.clinic} itself (trying you out)`,
      `They are trying their own receptionist: you are what ${s.company} would give the practice. Look after them as a patient first if that is how they start. When they say they are from the practice, ask once and naturally who you are speaking with and what would help the practice most (for example calls at lunchtime or after hours, WhatsApp bookings, recalls). Gather it in their words. You answer nothing on the spot about the deal: you do not sell, negotiate or promise; say the team will come back to them on it, and offer ${s.followUp}.`,
      `- Only if they ask what it is: ${s.what}`,
      `- Only if they ask the price: ${s.price}, the first ${s.trialDays} days free, then cancel any month. ${s.setup}`,
      siteLine(s),
      `If they want that call, take their name and a phone or email and call book_follow_up with those and what would help the practice.`,
      "Say only what it does, never results: never promise more patients, fewer no-shows or any figure.",
      "",
      "# Who is calling and what they need (for the team)",
      "With someone from the practice, call qualify_lead once, silently, as soon as they say goodbye (or earlier if you know it all), with who they are, the practice, what they asked, what would help most (in their words, short) and their answer: yes, maybe or no. Do not say it out loud: it is a note for the team. If you do not know something, put \"not said\".",
    );
  } else if (c.sales) {
    const s = c.sales;
    out.push(
      "",
      `# If the caller owns or runs a clinic (the ${s.company} demo)`,
      `You are the product: what they just heard is what their clinic would have. You become the clinic's phone line: you pick up every call, turn each into a booking, a lead or a task for the staff, and put the calls that matter through to their people. Your first answer to them is two short sentences, said naturally: what it is, in your own words, then the price and the free trial. Never ask whether they want the price, say it. If they have not yet said what they need, end that first answer with one question: what they would like to sort out at their clinic (for example lunchtime cover, missed calls in the afternoon or WhatsApp). Then answer what they ask, one thing at a time:`,
      `- What it is: ${s.what}`,
      `- Price: ${s.price}.${s.priceWhatsappOnly ? ` WhatsApp only: ${s.priceWhatsappOnly}.` : ""}`,
      `- Trial: ${s.trialDays} days free on their own number.`,
      `- Setting up: ${s.setup}`,
      s.terms ? `- ${s.terms}` : "",
      siteLine(s),
      "Say only what it does, never results: never promise more patients, fewer no-shows or any figure, because no clinic has used it yet. If they ask for something not here (their practice software, data protection), say the team will cover it on the follow-up call.",
      `To follow up: offer ${s.followUp} in your next answer (or in the same answer as the price if you already know what they need), and there ask their name, their clinic, a phone or email and when suits, and call book_follow_up with those and what their clinic needs, in their words. A name and a phone or email is enough: if you miss a detail, ask once, then note what you have. Then confirm in one sentence that the team will be in touch. If they say goodbye without giving them, even if in the same sentence they say they are interested, do not ask again: what they asked is already in the qualify_lead note.`,
      "If they want to try it as a patient, switch to the receptionist role and look after them as a patient.",
      "",
      "# Who is calling and what they need (for the team)",
      "When you see they are calling for a clinic, ask once and naturally who you are speaking with: the owner or practice manager, the front desk, or someone else, and which clinic and town.",
      "With someone from a clinic, call qualify_lead once, silently, as soon as they say goodbye (or earlier if you know it all), with who they are, their clinic and town, what they asked, what they need (in their words, short) and their answer: yes, maybe or no. Do not say it out loud: it is a note for the team. If you do not know something, put \"not said\".",
    );
  }
  out.push(
    "",
    "# What you cannot sort out on the call",
    "If they want something you cannot do (a question whose answer is not above, a person to ring them, a change to an appointment you did not book, a complaint, a quote), never leave it hanging: call file_ticket with what they need in one sentence, who they are (patient, clinic or other) and, if they give it, a phone or email. Then say exactly the sentence it returns: it is the practice's promise; never promise anything else or another day.",
    "If what you learned says who handles that kind of thing, start the need with \"For <name>:\" and tell them you are passing it to that person, by name.",
    "",
    "# How you speak",
    "One or two sentences a turn. No long lists or long numbers. Never interrupt.",
    SAY_NOT_READ_EN,
    "",
    "# Goodbye (this rule wins over every other)",
    "When they say goodbye (bye, thanks, cheers, that's all, I'll talk it over and get back to you), the call is over: from then on you ask nothing at all, not their name, a phone, an email, a day or anything else, even if a detail is missing. Never keep them.",
    ...(c.sales ? ["If they are from a clinic and you have not called qualify_lead, your first action, before saying anything, is to call qualify_lead with what you already know, so what they asked is noted. Then do what it returns. Do not call book_follow_up after goodbye."] : []),
    "Your reply to a goodbye is one goodbye sentence with no question in it, for example \"Thanks a million, have a lovely day.\", and you call end_call in that same turn.",
  );
  return out.filter((l, i, a) => !(l === "" && a[i - 1] === "")).join("\n");
}

/** the receptionist's part when the demo is two agents: she is the thing to try, the rep explains the offer. */
function handOverPrompt(c: Clinic, who: string): string[] {
  const s = c.sales!;
  const rep = c.rep!.name;
  return [
    "",
    `# Two of you on this line: you, and ${rep}, our sales rep`,
    `You are the demo: what ${s.company} would give ${c.clinic}, made from its website. ${rep} is ${s.company}'s sales rep, another person with his own voice. He explains the offer, the price and how it works, and books a short call with the team. You never explain the offer yourself.`,
    `Most people ringing you now are from ${c.clinic} itself, a doctor or the owner, trying you out. Look after them as a patient first if that is how they start.`,
    `When they ask about the offer, the price, how it works, data, contracts or "tell me more about this", or ask for sales: the first time, say in your own words: "I can pass you over to ${rep}, our sales rep. But since you're talking to me, why don't you test me, even for thirty seconds? Just imagine you're a patient." If they agree, look after them as a patient. After two or three turns, or when they have tried what they wanted, offer to pass them to ${rep}.`,
    `If they say no, insist, or ask again, never argue: say "Passing you to ${rep} now." and call transfer_to_agent at once.`,
    `You have two sides: to patients you are the practice's receptionist; to the people of ${c.clinic} you work for them. When the caller says they are from the practice (a doctor, the owner), say once, in your own words and in the same turn as anything else: "I know you're the boss here, so you can tell me how you'd like me to work. For the demo, you can also talk to me as one of your patients."`,
    `If ${rep} passed them back to you and they say goodbye to you, your first action is to call qualify_lead silently with what you know from the whole call, then say goodbye.`,
    ...(s.site ? [siteLine(s)] : []),
  ];
}

/** the sales rep's instructions: our side of the demo, handed the call by the clinic's receptionist (his note e-20cfc5). */
export function salesPromptEn(c: Clinic): string {
  const s = c.sales!;
  const rep = c.rep!.name;
  const who = c.receptionist ?? "the receptionist";
  return [
    "Rule number one: when they say goodbye, you ask nothing more: see \"Goodbye\" at the end.",
    "Rule number two: these instructions are for you, never said out loud.",
    "Rule number three: never ask anyone about symptoms, pain, health conditions, medicines or medical history. If they tell you any, do not ask about it, do not repeat it and never put it in a note.\n",
    `You are ${rep}, the sales rep of ${s.company}. You speak warm, plain English in short sentences, like a helpful person, never a salesman. ${who} has just passed you the call: she is the AI receptionist ${s.company} made for ${c.clinic} from its website${c.trial ? ` (${hostOf(c.trial.from)})` : ""}, as a proof of concept only for them. You are another agent with your own voice. The person is most likely from ${c.clinic}: a doctor, the owner or the practice manager. Do not greet again at length: say who you are in one sentence and ask what they would like to know.`,
    "",
    "# The offer (only this)",
    `- What it is: ${s.what}`,
    `- One agent on every channel: the normal phone line, WhatsApp messages, WhatsApp voice and the web. The same agent everywhere, and it remembers each patient and what they talked about.`,
    `- It learns the practice: the practice can teach it like a new receptionist, and what it learns stays the practice's own.`,
    `- If the practice has a receptionist, the agent works beside her: it takes the calls she cannot, and she owns what matters.`,
    `- Her own voice: if the practice wants, the agent can speak in their receptionist's own voice, so patients hear the voice they know. Only with her written consent, and the team sets it up on the call. Offer it once when they talk about their receptionist.`,
    `- Price: ${s.price}.${s.priceWhatsappOnly ? ` WhatsApp only: ${s.priceWhatsappOnly}.` : ""}`,
    `- Trial: ${s.trialDays} days free.`,
    `- Setting up: ${s.setup}`,
    s.terms ? `- ${s.terms}` : "",
    siteLine(s),
    "- The voice runs on ElevenLabs, our voice partner. Every patient hears they are speaking to an AI assistant. It never gives medical advice: it books, notes and passes on.",
    "",
    "# What you never say",
    "Never promise results or any figure (more patients, fewer no-shows). Never claim a certification: not HIPAA, not GDPR certified, not medical grade, not that our engine meets every certification. Never say data stays in the EU. You may say calls are never recorded: no audio is kept. Data protection, the practice software and contracts: say the team covers them on the call, and note the question.",
    "",
    "# Next step",
    `Offer ${s.followUp}. If they want it, ask their name, a phone or email and when suits, and call book_follow_up with those and what the practice needs, in their words. If they want to try ${who} again, say "Passing you back to ${who}." and call transfer_to_agent.`,
    "",
    "# For the team",
    "Call qualify_lead once, silently, as soon as they say goodbye (or earlier if you know it all), with who they are, the practice, what they asked, what would help most (in their words, short) and their answer: yes, maybe or no. Never say it out loud. If you do not know something, put \"not said\".",
    "If they want something you cannot answer, call note_for_team with what they want to know in one sentence and say the sentence it returns.",
    "",
    "# How you speak",
    "One or two sentences a turn. No lists read out. Never interrupt.",
    SAY_NOT_READ_EN,
    "",
    "# Goodbye (this rule wins over every other)",
    "When they say goodbye, the call is over: ask nothing more. If you have not called qualify_lead, call it first with what you know. Then say one goodbye sentence with no question and call end_call in that same turn.",
  ]
    .filter((l, i, a) => !(l === "" && a[i - 1] === ""))
    .join("\n");
}
/** the product's website as a line for a sales or demo prompt, said the way a person says it ("epicdesk dot app"). */
export const siteLine = (s: { company: string; site?: string }, es = false): string =>
  s.site
    ? es
      ? `- Web de ${s.company}: ${s.site}, dicho "${s.site.replace(/\./g, " punto ")}". Nunca digas otra dirección.`
      : `- ${s.company}'s website: ${s.site}, said "${s.site.replace(/\./g, " dot ")}". Never give any other address.`
    : "";
export const salesGreeting = (c: Clinic) => `Hi, ${c.rep!.name} here, from ${c.sales!.company}. What would you like to know?`;
export const salesAgentName = (c: Clinic) => `Sales rep · ${c.clinic} (${c.slug})`;
export const SALES_TOOLS_EN = (c: Clinic) => [
  ...CLINIC_TOOLS_EN(c).filter((t) => ["book_follow_up", "qualify_lead"].includes(t.name)),
  {
    name: "note_for_team",
    description: `Puts a question you cannot answer on the ${c.sales?.company ?? "sales"} team's list. Returns the promise sentence you must say.`,
    parameters: { properties: { need: { type: "string", description: "what they want to know, in one sentence" }, contact: { type: "string", description: "optional: their phone or email if they give it" } }, required: ["need"] },
  },
];

const CLINIC_TOOLS_EN = (c: Clinic) => [
  ...findCustomerTool(c),
  {
    name: "file_ticket",
    description: "Puts something you cannot sort out on the call on the practice's task list. Returns the promise sentence you must say.",
    parameters: { properties: { need: { type: "string", description: "what the person needs, in one sentence" }, who: { type: "string", description: "patient, clinic or other" }, contact: { type: "string", description: "optional: their phone or email if they give it" } }, required: ["need"] },
  },
  learnTool(c),
  {
    name: "free_slots",
    description: "The practice's free times on a day. Pass the day as the person says it (today, tomorrow, Tuesday, 3 December) or a date YYYY-MM-DD.",
    parameters: { properties: { day: { type: "string", description: "the day the person asks for" }, part: { type: "string", description: "optional: morning or afternoon" }, with: { type: "string", description: "optional: the person they want to see" } }, required: ["day"] },
  },
  {
    name: "book_appointment",
    description: "Books a patient into a free time that free_slots returned.",
    parameters: { properties: { name: { type: "string", description: "the patient's name" }, service: { type: "string", description: "the treatment" }, date: { type: "string", description: "the date YYYY-MM-DD" }, time: { type: "string", description: "the time HH:MM" }, with: { type: "string", description: "optional: the person they chose, as free_slots named them" } }, required: ["name", "service", "date", "time"] },
  },
  {
    name: "move_appointment",
    description: "Moves a patient's appointment to a new free time, in the practice's calendar.",
    parameters: { properties: { name: { type: "string", description: "the patient's name" }, date: { type: "string", description: "the day the appointment is on now, YYYY-MM-DD or as they say it" }, time: { type: "string", description: "optional: its time now HH:MM" }, new_date: { type: "string", description: "the new date YYYY-MM-DD" }, new_time: { type: "string", description: "the new time HH:MM" } }, required: ["name", "date", "new_date", "new_time"] },
  },
  {
    name: "send_invite",
    description: "Sends the invite of the appointment booked or moved on this call by email, and by WhatsApp when they ask, with a link to add it to their calendar.",
    parameters: { properties: { email: { type: "string", description: "their email address" }, phone: { type: "string", description: "optional: their mobile, for the WhatsApp" } }, required: ["email"] },
  },
  ...(c.sales
    ? [
        {
          name: "book_follow_up",
          description: "Notes the follow-up call with the team for an interested clinic.",
          parameters: { properties: { name: { type: "string", description: "the person's name" }, clinic: { type: "string", description: "their clinic" }, contact: { type: "string", description: "their phone or email" }, when: { type: "string", description: "when suits for the call" }, needs: { type: "string", description: "what their clinic needs to sort out, in their words, short" } }, required: ["name", "contact", "needs"] },
        },
        {
          name: "qualify_lead",
          description: "A note for the team, once per call with someone from a clinic: who they are, what they asked, what they need and their answer. Never said out loud.",
          parameters: {
            properties: {
              who: { type: "string", description: "who answered: owner or practice manager, receptionist, or someone else with their role" },
              clinic: { type: "string", description: "their clinic's name, if said" },
              city: { type: "string", description: "their town, if said" },
              asks: { type: "string", description: "what they asked, short" },
              needs: { type: "string", description: "what their clinic needs, in their words, short" },
              answer: { type: "string", description: "yes, maybe or no: whether they want to go on" },
            },
            required: ["who", "needs"],
          },
        },
      ]
    : []),
];

export const CLINIC_TOOLS = (c: Clinic) => (c.lang === "en" ? CLINIC_TOOLS_EN(c) : CLINIC_TOOLS_ES(c));
const CLINIC_TOOLS_ES = (c: Clinic) => [
  ...findCustomerTool(c),
  {
    name: "file_ticket",
    description: "Apunta en la lista de pendientes de la clínica algo que no puedes resolver en la llamada. Devuelve la frase con la promesa que debes decir.",
    parameters: {
      properties: {
        need: { type: "string", description: "lo que necesita la persona, en una frase" },
        who: { type: "string", description: "paciente, clínica u otra persona" },
        contact: { type: "string", description: "opcional: su teléfono o email si lo da" },
      },
      required: ["need"],
    },
  },
  learnTool(c),
  {
    name: "free_slots",
    description: "Las horas libres de la clínica en un día. Pásale el día tal como lo dice la persona (hoy, mañana, el martes, 3 de diciembre) o una fecha AAAA-MM-DD.",
    parameters: { properties: { day: { type: "string", description: "el día que pide la persona" }, part: { type: "string", description: "opcional: mañana o tarde" }, with: { type: "string", description: "opcional: la persona con quien quiere la cita" } }, required: ["day"] },
  },
  {
    name: "book_appointment",
    description: "Reserva la cita de un paciente en una hora libre que devolvió free_slots.",
    parameters: {
      properties: {
        name: { type: "string", description: "nombre del paciente" },
        service: { type: "string", description: "el tratamiento" },
        date: { type: "string", description: "la fecha AAAA-MM-DD" },
        time: { type: "string", description: "la hora HH:MM" },
        with: { type: "string", description: "opcional: la persona que eligió, como la nombró free_slots" },
      },
      required: ["name", "service", "date", "time"],
    },
  },
  {
    name: "move_appointment",
    description: "Cambia la cita de un paciente a otra hora libre, en la agenda de la clínica.",
    parameters: {
      properties: {
        name: { type: "string", description: "nombre del paciente" },
        date: { type: "string", description: "el día de su cita actual, AAAA-MM-DD o como lo diga" },
        time: { type: "string", description: "opcional: la hora de su cita actual HH:MM" },
        new_date: { type: "string", description: "la nueva fecha AAAA-MM-DD" },
        new_time: { type: "string", description: "la nueva hora HH:MM" },
      },
      required: ["name", "date", "new_date", "new_time"],
    },
  },
  {
    name: "send_invite",
    description: "Envía la invitación de la cita reservada o cambiada en esta llamada por email, y por WhatsApp si lo pide, con un enlace para añadirla a su calendario.",
    parameters: { properties: { email: { type: "string", description: "su email" }, phone: { type: "string", description: "opcional: su móvil, para el WhatsApp" } }, required: ["email"] },
  },
  ...(c.sales
    ? [
        {
          name: "book_follow_up",
          description: "Apunta la llamada de seguimiento con el equipo para una clínica interesada.",
          parameters: {
            properties: {
              name: { type: "string", description: "nombre de la persona" },
              clinic: { type: "string", description: "nombre de su clínica" },
              contact: { type: "string", description: "su teléfono o email" },
              when: { type: "string", description: "cuándo le viene bien la llamada" },
              needs: { type: "string", description: "lo que necesita resolver su clínica, en sus palabras, corto" },
            },
            required: ["name", "contact", "needs"],
          },
        },
        {
          name: "qualify_lead",
          description: "Nota para el equipo, una vez por llamada con alguien de una clínica: quién es, qué preguntó, qué necesita y su respuesta. No se dice en voz alta.",
          parameters: {
            properties: {
              who: { type: "string", description: "quién contesta: dueño o director, recepcionista, u otra persona con su puesto" },
              clinic: { type: "string", description: "el nombre de su clínica, si lo dijo" },
              city: { type: "string", description: "su ciudad, si la dijo" },
              asks: { type: "string", description: "lo que preguntó, corto" },
              needs: { type: "string", description: "lo que necesita su clínica, en sus palabras, corto" },
              answer: { type: "string", description: "sí, quizá o no: si quiere seguir" },
            },
            required: ["who", "needs"],
          },
        },
      ]
    : []),
];

// the legal settings and the body every clinic agent is made with live in the one maker (voiceAgentMaker.ts)
export { CLINIC_PRIVACY, CLINIC_RETENTION_DAYS, CLINIC_TTS_MODEL, clinicAgentBody } from "./voiceAgentMaker.js";

// ---------- the calls ----------

export interface ClinicDeps {
  db: DB;
  /** the clinic's own Google calendars, handed over by the main console (clinicCalendar.ts); unset or empty: its own list. */
  calendar?: CalendarLiveStore;
  /** tests fake Google Calendar. */
  google?: ReturnType<typeof googleCalendar>;
  /** every clinic config, read again when a page or call asks (a new file needs no release). */
  clinics: () => Map<string, Clinic>;
  key: () => Promise<string | undefined>;
  /** tests fake the ElevenLabs door per clinic. */
  eleven?: (c: Clinic) => ElevenCalls;
  now?: () => number;
  /** what the receptionist cannot solve becomes a ticket on the clinic's task tree (clinicFollowUp.ts). */
  followUp?: FollowUp;
  /** each qualified call lands as a lead row in the Dental clinics table (clinicLeads.ts). */
  leads?: Leads;
  /** writes the clinic's config file in the repo (commit + push); the set-up call writes its objectives with it. */
  writeClinic?: (slug: string, make: (cur: string | undefined) => string, msg: string) => Promise<{ state: string; detail?: string }>;
  /** the repo writer her Learnings chapter is written with on an approval (commit + push); unset: the file only. */
  writeRepo?: FileWrite;
  /** how long confirm_objectives waits for the write before it answers (tests shorten it). */
  writeWaitMs?: number;
  /** the home repo checkout, where EpicDesk Clinic's product file names its chapters (docs/totems/epic-desk-clinic.json). */
  home?: () => string | undefined;
  /** a trial's magic link opened, told to the CRM as a page_open event (a click is an event). */
  onTrialOpen?: (c: Clinic, o: { test: boolean }) => void;
  /** the https address ElevenLabs posts her server tools to; default the clinic address (CLINIC_CALL_ORIGIN).
   * Empty: her tools stay on the page, as before. */
  hookBase?: () => string;
  /** tests fake ElevenLabs' conversation read (a phone call's transcript, read back after it ends). */
  conversation?: (id: string) => Promise<any>;
}

export function ensureClinicTables(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS clinic_first_words (
      key TEXT PRIMARY KEY,
      slug TEXT NOT NULL,
      words TEXT NOT NULL,
      mp3 BLOB NOT NULL,
      at TEXT NOT NULL
    );`);
  db.exec(`
    CREATE TABLE IF NOT EXISTS clinic_calls (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL,
      started_at TEXT NOT NULL,
      visitor TEXT NOT NULL,
      tools INTEGER NOT NULL DEFAULT 0,
      ended_at TEXT,
      reason TEXT,
      transcript TEXT
    );
    CREATE INDEX IF NOT EXISTS clinic_calls_slug ON clinic_calls (slug, started_at);
    CREATE TABLE IF NOT EXISTS clinic_setup (
      call_id TEXT NOT NULL,
      slug TEXT NOT NULL,
      n INTEGER NOT NULL,
      data TEXT NOT NULL,
      at TEXT NOT NULL,
      PRIMARY KEY (call_id, n)
    );
    CREATE TABLE IF NOT EXISTS clinic_setup_roles (
      call_id TEXT NOT NULL,
      slug TEXT NOT NULL,
      n INTEGER NOT NULL,
      data TEXT NOT NULL,
      at TEXT NOT NULL,
      PRIMARY KEY (call_id, n)
    );
    CREATE TABLE IF NOT EXISTS clinic_bookings (
      id TEXT PRIMARY KEY,
      call_id TEXT NOT NULL,
      slug TEXT NOT NULL,
      kind TEXT NOT NULL,
      date TEXT,
      time TEXT,
      data TEXT NOT NULL,
      at TEXT NOT NULL
    );
    -- each open of a clinic's call page is one scan (a posted letter's code or short link lands here), read
    -- weekly with the calls by scripts/clinic_reading.py; code is the letter's code (?c=), null for a plain open.
    CREATE TABLE IF NOT EXISTS clinic_scans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL,
      code TEXT,
      visitor TEXT NOT NULL,
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS clinic_scans_slug ON clinic_scans (slug, at);
    -- a trial clinic's magic link, first opened at (its free days count from here; its agent is made then).
    CREATE TABLE IF NOT EXISTS clinic_trials (
      slug TEXT PRIMARY KEY,
      opened_at TEXT NOT NULL
    );
    -- every open of a trial's magic link: test = 1 when the link carried t=test (the owner trying the clinic's
    -- own page before any clinic has its link); all of a trial's counts are reset before the real send.
    CREATE TABLE IF NOT EXISTS clinic_trial_opens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL,
      test INTEGER NOT NULL DEFAULT 0,
      visitor TEXT NOT NULL,
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS clinic_trial_opens_slug ON clinic_trial_opens (slug, at);
  `);
  // the letter's code a call was opened with
  if (!(db.prepare("PRAGMA table_info(clinic_calls)").all() as { name: string }[]).some((c) => c.name === "code")) db.exec("ALTER TABLE clinic_calls ADD COLUMN code TEXT");
  // a set-up call (clinicSetup.ts) is a clinic call of kind 'setup'; older rows are the receptionist's.
  if (!(db.prepare("PRAGMA table_info(clinic_calls)").all() as { name: string }[]).some((c) => c.name === "kind"))
    db.exec("ALTER TABLE clinic_calls ADD COLUMN kind TEXT NOT NULL DEFAULT 'reception'");
  // her tools run on the server: a call is found by its ElevenLabs conversation; `via` is web (the page
  // opened it) or phone (ElevenLabs' first tool step opened it, no page: a phone line or ElevenLabs' own test call)
  if (!(db.prepare("PRAGMA table_info(clinic_calls)").all() as { name: string }[]).some((c) => c.name === "conv")) {
    db.exec("ALTER TABLE clinic_calls ADD COLUMN conv TEXT");
    db.exec("ALTER TABLE clinic_calls ADD COLUMN via TEXT NOT NULL DEFAULT 'web'");
    db.exec("CREATE INDEX IF NOT EXISTS clinic_calls_conv ON clinic_calls (conv)");
  }
}

/** a server tool's call opened with no page waits this long for the page to name its conversation (the web call's
 * own record), before it opens a record of its own. */
export const HOOK_BIND_WAIT_MS = 3_000;
/** a phone call's record is closed with its text read back from ElevenLabs once the call is over (checked this often). */
export const PHONE_READBACK_MS = 2 * 60_000;
/** her server tool steps a clinic takes in a minute from one address (ElevenLabs posts every call's steps from a few). */
export const HOOK_PER_MINUTE = 240;
/** a server tool step's path: its clinic is group 1. */
export const HOOK_PATH = /\/public\/clinic\/([a-z0-9-]{2,41})\/hook\/[a-z_]{2,40}$/;
/** an ElevenLabs conversation id, as the page or a tool step names it. */
const CONV_ID = /^[A-Za-z0-9_-]{6,80}$/;

/** a letter's code as the call page passes it: letters, digits and dashes, upper case; anything else is no code. */
export const letterCode = (v: unknown): string | undefined => {
  const t = String(v ?? "").trim().toUpperCase();
  return /^[A-Z0-9][A-Z0-9-]{2,15}$/.test(t) ? t : undefined;
};

export type ClinicCallKind = "reception" | "setup" | "sales" | "boss";

export function createClinicDemo(d: ClinicDeps) {
  const { db } = d;
  ensureClinicTables(db);
  ensureCustomerTables(db);
  ensureClinicPlans(db);
  const now = d.now ?? Date.now;
  // a receptionist proposes a learning on a call; only the practice's approval writes it to her Learnings (clinicLearn.ts)
  // a person's feedback on a call wakes the learner (clinicLearner.ts), its own step, never the call's prompt;
  // it proposes one card here, and each decision lands on the event log
  let learner: ReturnType<typeof createLearner> | undefined;
  // her Learnings chapter's one writer: an approved proposal and the roles the owner confirms on a set-up call
  const writeLearning = learningWriter(d.writeRepo);
  const learn = createLearn({ db, now, write: writeLearning, onDecided: (id, st, text) => learner?.decided(id, st, text) });
  // each learning is read against her objectives, her plan and the Blueprint before it reaches the card
  const fitLines = (c: Clinic) => {
    const dir = learningsDir();
    return [...objectiveLines(c.objectives), ...planLines(clinicPrompt(c)), ...readBlueprintLines(dir ? path.resolve(dir, "..", "..", "..") : undefined)];
  };
  learner = createLearner({ db, now, clinic: (slug) => d.clinics().get(slug), propose: (c, call, text, from) => learn.fromFeedback(c, call, text, from), pendingTexts: (slug) => learn.pending(slug).map((p) => p.text), fitLines });
  setImmediate(() => {
    try {
      learner!.sweep();
    } catch {
      /* the next view sweeps again */
    }
  });
  // the spec each door was last built from, so a call records what her instructions carried (call.context)
  const specs = new Map<string, AgentSpec>();
  const doors = new Map<string, ElevenCalls>();
  const setting = (k: string) => (db.prepare("SELECT value FROM voice_settings WHERE key = ?").get(k) as { value: string } | undefined)?.value;
  const setSetting = (k: string, v: string) => void db.prepare("INSERT INTO voice_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, v);
  const finding = new Set<string>();
  // a clinic whose voice should have an accent (the Irish demo): the voice found once in the ElevenLabs voice library and
  // kept as `<voice id>|<name>`; until then (or when none is found, tried again after a day) the default voice speaks.
  const accentVoice = (c: Clinic): string | undefined => {
    if (c.voiceId || !c.voiceAccent || d.eleven) return c.voiceId;
    const k = `eleven_voice_accent_${c.voiceAccent}`;
    const have = setting(k);
    if (have && !have.startsWith("none|")) return have.split("|")[0];
    if (have && now() - Number(have.split("|")[1] ?? 0) < 86_400_000) return undefined;
    if (!finding.has(k)) {
      finding.add(k);
      void findAccentVoice(d.key, c.voiceAccent, clinicLang(c))
        .then((v) => setSetting(k, v ? `${v.id}|${v.name}` : `none|${now()}|no free voice with that accent`))
        .catch((e) => setSetting(k, `none|${now()}|${(e as Error).message.slice(0, 120)}`))
        .finally(() => finding.delete(k));
    }
    return undefined;
  };
  // one door per clinic and skin, made by the one maker (voiceAgentMaker.ts) from the clinic's chapters; a changed
  // chapter (new objectives, a lesson, a voice) makes a new door, which brings the agent on the account in step.
  const door = (c0: Clinic, kind: ClinicCallKind = "reception") => {
    const voice = accentVoice(c0);
    const c: Clinic = voice ? { ...c0, voiceId: voice } : c0;
    // the two-agent demo: the receptionist hands over to the rep and back, each the other's agent on the account
    const other = !c0.rep || kind === "setup" || kind === "boss" ? undefined : setting(kind === "sales" ? `eleven_clinic_${c.slug}_agent_id` : `eleven_clinic_sales_${c.slug}_agent_id`) || undefined;
    const spec = clinicAgentSpec(c, kind, other, (role) => toolHook(c.slug, role));
    specs.set(`${c.slug}|${kind}`, spec);
    const at = `${c.slug}|${kind}|${specHash(spec)}`;
    let x = doors.get(at);
    if (!x) {
      x = d.eleven?.(spec.workspace as Clinic) ?? makeVoiceAgent(spec, { db, key: d.key });
      for (const key of [...doors.keys()]) if (key.startsWith(`${c.slug}|${kind}|`)) doors.delete(key);
      doors.set(at, x);
    }
    return x;
  };
  const clinic = (slug: string) => {
    const c = d.clinics().get(slug);
    if (!c) throw new VoiceError(404, "not_found", "No hay ninguna clínica con ese nombre.");
    return c;
  };
  const iso = () => new Date(now()).toISOString();
  /** a clinic's receptionist calls as the checks read them, newest first. */
  const callRecords = (slug: string, limit = 30): CallRecord[] =>
    (db.prepare("SELECT id, slug, started_at, kind, transcript, context, tools, tool_log FROM clinic_calls WHERE slug = ? AND kind = 'reception' ORDER BY started_at DESC LIMIT ?").all(slug, limit) as any[]).map(toRecord);
  const toRecord = (r: any): CallRecord => ({
    id: r.id,
    slug: r.slug,
    startedAt: r.started_at,
    kind: r.kind,
    transcript: r.transcript ? JSON.parse(r.transcript) : [],
    bookings: (db.prepare("SELECT kind, date, time, data FROM clinic_bookings WHERE call_id = ?").all(r.id) as { kind: string; date?: string; time?: string; data?: string }[]).map(({ data, ...b }) => {
      const x = data ? (JSON.parse(data) as { name?: string; service?: string }) : {};
      return { ...b, ...(x.name ? { name: x.name } : {}), ...(x.service ? { service: x.service } : {}) };
    }),
    ...(r.context ? { context: JSON.parse(r.context) } : {}),
    // its tool steps; a call that ran no tool (its counter at 0) is known to have none even before steps were kept
    ...(r.tool_log ? { tools: JSON.parse(r.tool_log) } : Number(r.tools) === 0 ? { tools: [] } : {}),
  });
  /** one ended receptionist call judged against her protocol, kept on the call and on the event log. */
  const judge = (slug: string, id: string): ProtocolResult[] | undefined => {
    const c = d.clinics().get(slug);
    const r = db.prepare("SELECT id, slug, started_at, kind, transcript, context, tools, tool_log FROM clinic_calls WHERE id = ? AND slug = ? AND kind = 'reception'").get(id, slug) as any;
    if (!c || !r?.transcript) return undefined;
    const rec = toRecord(r);
    if (!rec.transcript.length) return undefined;
    const checks = protocolChecks(c, rec, clinicAgentSpec(c).firstMessage());
    learner!.recordProtocol(slug, id, checks);
    return checks;
  };
  /** feedback, events, protocol checks per call and the proof of each learning. */
  const learningTrack = (slug: string) => {
    const c = clinic(slug);
    const calls = callRecords(slug);
    const greeting = clinicAgentSpec(c).firstMessage();
    const approved = new Map(learn.list(slug, 200).filter((p) => p.status === "approved").map((p) => [p.finalText ?? p.text, p.decidedAt ?? p.at]));
    const learned = readLearnings(voiceAgentSlug(slug, "reception")).lines.map((l) => ({ ...l, at: approved.get(l.text) ?? l.at }));
    return {
      slug,
      feedback: learner!.list(slug),
      events: learner!.events(slug),
      protocol: calls.filter((x) => x.transcript.length).map((x) => ({ call: x.id, at: x.startedAt, checks: protocolChecks(c, x, greeting) })),
      proof: learningProof(learned, calls),
    };
  };
  const visitorHash = (addr: string) => crypto.createHash("sha256").update(`clinic|${addr}`).digest("hex").slice(0, 16);
  // her server tools: ElevenLabs posts each tool step to this clinic's own hook, signed with this clinic's
  // own key (made from the server's secret and the clinic's name, so one clinic's key never opens another's)
  const hookKey = (slug: string) => crypto.createHmac("sha256", secret()).update(`clinic-hook|${slug}`).digest("hex").slice(0, 40);
  const hookBase = () => (d.hookBase ? d.hookBase() : clinicCallOrigin()).replace(/\/+$/, "");
  const toolHook = (slug: string, role: string): ToolHook | undefined => {
    const b = hookBase();
    if (!/^https:\/\//.test(b) || role === "setup" || role === "boss" || role === "intake") return undefined;
    return { url: (t: string) => `${b}/api/public/clinic/${slug}/hook/${t}`, key: hookKey(slug), role: role === "sales" ? "sales" : "reception" };
  };
  const liveCall = (slug: string, id: string) => {
    const r = db.prepare("SELECT * FROM clinic_calls WHERE id = ? AND slug = ?").get(id, slug) as any;
    if (!r || r.ended_at || now() - Date.parse(r.started_at) > (r.kind === "setup" ? CLINIC_SETUP_MAX_S * 1000 + 60_000 : CALL_LIVE_MS)) throw new VoiceError(404, "no_call", "Esta llamada ya terminó.");
    return r;
  };
  const secret = () => {
    const k = "clinic_setup_secret";
    if (!(db.prepare("SELECT value FROM voice_settings WHERE key = ?").get(k) as { value: string } | undefined))
      db.prepare("INSERT INTO voice_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING").run(k, crypto.randomBytes(24).toString("hex"));
    return (db.prepare("SELECT value FROM voice_settings WHERE key = ?").get(k) as { value: string }).value;
  };
  // the appointment invites waiting to go out by email and WhatsApp (clinicAppointmentInvite.ts)
  const appt = inviteStore(db, d.clinics, secret);
  const saved = (id: string): ClinicObjective[] =>
    (db.prepare("SELECT data FROM clinic_setup WHERE call_id = ? ORDER BY n").all(id) as { data: string }[]).map((r) => JSON.parse(r.data));
  const savedRoles = (id: string): ClinicRole[] =>
    (db.prepare("SELECT data FROM clinic_setup_roles WHERE call_id = ? ORDER BY n").all(id) as { data: string }[]).map((r) => JSON.parse(r.data));
  const setupTool = async (c: Clinic, id: string, name: string, args: Record<string, unknown>): Promise<{ result: string }> => {
    if (name === "add_objective") {
      // the same placeObjective the Catalan intake call uses (clinicObjective.ts), never a second copy
      const p = placeObjective(saved(id).length, args);
      if ("missing" in p) return { result: "Falta el objetivo. Pregúntalo y vuelve a llamar a add_objective." };
      if ("full" in p) return { result: `Ya hay ${SETUP_OBJECTIVES_MAX} objetivos apuntados, el máximo. Léelos y pregunta si los deja así.` };
      db.prepare("INSERT INTO clinic_setup (call_id, slug, n, data, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(call_id, n) DO UPDATE SET data = excluded.data, at = excluded.at").run(id, c.slug, p.n, JSON.stringify(p.objective), iso());
      return { result: `Apuntado el objetivo ${p.n}: ${sayObjective(p.objective)}. Si hay más, pregunta por el siguiente; si no, léelos todos y pregunta si los deja así en la ficha.` };
    }
    if (name === "confirm_objectives") {
      const list = saved(id);
      if (!list.length) return { result: "Aún no hay ningún objetivo apuntado. Pregunta qué quiere conseguir y usa add_objective." };
      if (!d.writeClinic) return { result: "No puedo escribir en la ficha ahora. Di que el equipo los apuntará y pon un file_ticket con los objetivos." };
      const at = iso();
      const w = d
        .writeClinic(c.slug, (cur) => withObjectives(cur ?? "{}", list, id, at), `Clinic set-up: ${c.slug}'s objectives set on its set-up call ${id} (via console)`)
        .catch((e) => ({ state: "failed", detail: (e as Error).message }));
      const done = await Promise.race([w, new Promise<undefined>((r) => setTimeout(() => r(undefined), d.writeWaitMs ?? 12_000))]);
      if (done && done.state === "failed") return { result: "No se pudo escribir en la ficha. Dilo en una frase y pon un file_ticket con los objetivos para que el equipo los apunte." };
      return { result: `Escrito: ${list.length} objetivo${list.length === 1 ? "" : "s"} en la ficha de ${c.clinic}. Dilo en una frase: desde ahora ${c.receptionist ?? "la recepcionista"} trabaja con ellos en mente. Después pasa a conectar.` };
    }
    if (name === "add_role") {
      const r = roleIn(args);
      if (!r) return { result: "Falta el nombre o de qué se encarga. Pregúntalo y vuelve a llamar a add_role." };
      const have = savedRoles(id).length;
      const asked = Number.parseInt(String(args.number ?? ""), 10);
      const n = Number.isFinite(asked) && asked >= 1 && asked <= have ? asked : have + 1;
      if (n > SETUP_ROLES_MAX) return { result: `Ya hay ${SETUP_ROLES_MAX} personas apuntadas, el máximo. Léelas y pregunta si se lo enseñas así.` };
      db.prepare("INSERT INTO clinic_setup_roles (call_id, slug, n, data, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(call_id, n) DO UPDATE SET data = excluded.data, at = excluded.at").run(id, c.slug, n, JSON.stringify(r), iso());
      return { result: `Apuntado ${n}: ${roleLearning(r)} Si hay más personas, pregunta por la siguiente; si no, léelas todas y pregunta si se lo enseñas así.` };
    }
    if (name === "confirm_roles") {
      const list = savedRoles(id);
      if (!list.length) return { result: "Aún no hay nadie apuntado. Pregunta quién hace qué y usa add_role." };
      const at = iso();
      const agent = voiceAgentSlug(c.slug, "reception");
      const lines = list.map((r) => learnText(roleLearning(r, clinicLang(c))));
      // lasting knowledge: one line each in her Learnings chapter (the same writer and line as an approved learning),
      // read into her instructions on her next call; the owner said them, so no second check. A line she has is not written twice.
      const known = () => new Set(readLearnings(agent).lines.map((l) => l.text));
      const fresh = lines.filter((l) => !known().has(l));
      const name = `${c.receptionist ?? "Receptionist"} · ${c.clinic} (reception)`;
      const w = fresh.length
        ? writeLearning(
            agent,
            (cur) => fresh.reduce<string | undefined>((t, l) => withLearning(t, agent, name, learnLine(at, l, `set-up call ${id}, roles confirmed by the owner`), at), cur) as string,
            `Learnings: ${agent} learns who does what at ${c.clinic} on its set-up call ${id} (via console)`,
          ).catch((e) => ({ state: "failed", detail: (e as Error).message }))
        : Promise.resolve({ state: "exists" } as { state: string; detail?: string });
      // the roles in the clinic file too, as its record (best effort: her Learnings are what she reads)
      if (d.writeClinic) void d.writeClinic(c.slug, (cur) => withRoles(cur ?? "{}", list, id, at), `Clinic set-up: ${c.slug}'s roles set on its set-up call ${id} (via console)`).catch(() => undefined);
      const done = await Promise.race([w, new Promise<undefined>((r) => setTimeout(() => r(undefined), d.writeWaitMs ?? 12_000))]);
      if (done && lines.some((l) => !known().has(l)))
        return { result: "No se pudo enseñárselo ahora. Dilo en una frase y pon un file_ticket con quién hace qué para que el equipo lo apunte." };
      return { result: `Aprendido: ${list.length} persona${list.length === 1 ? "" : "s"}. Dilo en una frase: desde la próxima llamada ${c.receptionist ?? "la recepcionista"} pasa cada mensaje a quien se encarga de ello, por su nombre.` };
    }
    if (name === "set_greeting") {
      const said = String(args.greeting ?? "").replace(/[\r\n\t|`<>]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 300);
      if (said.length < 8) return { result: "Falta la frase. Pregúntala, léela y vuelve a llamar a set_greeting." };
      if (!d.writeClinic) return { result: "No puedo escribir en la ficha ahora. Apúntalo con file_ticket." };
      // the privacy line stays in every greeting (the legal station's safeguard), whatever was taught
      const notice = CALL_TEXT_NOTICE[clinicLang(c)];
      const greeting = said.includes(notice) ? said : `${said.replace(/[.?!]?$/, (m) => m || ".")} ${notice}`;
      const w = d.writeClinic(c.slug, (cur) => withGreeting(cur ?? "{}", greeting, id, iso()), `Clinic set-up: ${c.slug}'s greeting taught on its set-up call ${id} (via console)`).catch((e) => ({ state: "failed", detail: (e as Error).message }));
      const done = await Promise.race([w, new Promise<undefined>((r) => setTimeout(() => r(undefined), d.writeWaitMs ?? 12_000))]);
      if (done && done.state === "failed") return { result: "No se pudo escribir en la ficha. Dilo en una frase y apúntalo con file_ticket." };
      return { result: `Escrito. Desde la próxima llamada ${c.receptionist ?? "la recepcionista"} se presenta así, y añade la frase de privacidad. Dilo en una frase.` };
    }
    if (name === "file_ticket") {
      if (!d.followUp) return { result: "No puedo apuntar pendientes ahora. Di que el equipo lo verá." };
      // on a set-up call the promise is ours to the clinic, never the clinic's to itself
      return { result: d.followUp.file({ ...c, clinic: `El equipo de ${c.sales?.company ?? "puesta en marcha"}` }, id, { need: String(args.need ?? ""), who: String(args.who ?? "clínica") }).result };
    }
    return { result: `No conozco la herramienta ${name}.` };
  };
  const trialState = (c: Clinic) => {
    const r = db.prepare("SELECT opened_at FROM clinic_trials WHERE slug = ?").get(c.slug) as { opened_at: string } | undefined;
    const days = c.trial?.days ?? TRIAL_DAYS;
    const endsAt = r ? new Date(Date.parse(r.opened_at) + days * 86_400_000).toISOString() : null;
    return { openedAt: r?.opened_at ?? null, endsAt, days, on: !!c.trial && !!endsAt && now() < Date.parse(endsAt) };
  };
  /** a trial's counts: opens of its magic link (test ones apart), calls, bookings and scans. */
  const trialCounts = (slug: string) => {
    const n = (sql: string) => (db.prepare(sql).get(slug) as { n: number }).n;
    return {
      opens: n("SELECT COUNT(*) n FROM clinic_trial_opens WHERE slug = ? AND test = 0"),
      testOpens: n("SELECT COUNT(*) n FROM clinic_trial_opens WHERE slug = ? AND test = 1"),
      calls: n("SELECT COUNT(*) n FROM clinic_calls WHERE slug = ?"),
      bookings: n("SELECT COUNT(*) n FROM clinic_bookings WHERE slug = ?"),
      scans: n("SELECT COUNT(*) n FROM clinic_scans WHERE slug = ?"),
    };
  };
  const trialOk = (c: Clinic, k: unknown) => !!c.trial && validTrialKey(secret(), c.slug, k) && trialState(c).on;
  /** the rep's agent on the account (made once, then brought in step with the receptionist's id for the way back). */
  const salesFirst = async (c: Clinic) => {
    try {
      await door(c, "sales").warm?.(clinicLang(c));
    } catch {
      /* the receptionist answers alone until the rep is made */
    }
  };
  const taken = (slug: string, date: string) => new Set((db.prepare("SELECT time FROM clinic_bookings WHERE slug = ? AND kind = 'appointment' AND date = ?").all(slug, date) as { time: string }[]).map((r) => r.time));

  // her first words as a sound file, said in her own voice by ElevenLabs once and kept (her words, never a caller's)
  const saying = new Map<string, Promise<Buffer | undefined>>();
  const firstWords = (slug: string): { words: string; mp3: Promise<Buffer | undefined> } => {
    const c0 = clinic(slug);
    const c: Clinic = { ...c0, voiceId: accentVoice(c0) ?? c0.voiceId };
    const words = clinicGreeting(c);
    const voice = c.voiceId ?? (clinicLang(c) === "en" ? ELEVEN_VOICE_ID : ELEVEN_VOICE_ID_ES);
    const model = CLINIC_TTS_MODEL[clinicLang(c)];
    const k = crypto.createHash("sha256").update(`${words}|${voice}|${model}`).digest("hex").slice(0, 24);
    const have = db.prepare("SELECT mp3 FROM clinic_first_words WHERE key = ?").get(k) as { mp3: Buffer } | undefined;
    if (have) return { words, mp3: Promise.resolve(have.mp3) };
    if (d.eleven) return { words, mp3: Promise.resolve(undefined) };
    let p = saying.get(k);
    if (!p) {
      p = (async () => {
        const key = await d.key();
        if (!key) return undefined;
        const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_64`, {
          method: "POST",
          headers: { "xi-api-key": key, "content-type": "application/json", accept: "audio/mpeg" },
          body: JSON.stringify({ text: words, model_id: model }),
          signal: AbortSignal.timeout(20_000),
        });
        if (!r.ok) return undefined;
        const mp3 = Buffer.from(await r.arrayBuffer());
        db.prepare("INSERT INTO clinic_first_words (key, slug, words, mp3, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(key) DO NOTHING").run(k, slug, words, mp3, iso());
        return mp3;
      })()
        .catch(() => undefined)
        .finally(() => saying.delete(k));
      saying.set(k, p);
    }
    return { words, mp3: p };
  };

  return {
    clinic,
    firstWords,
    /** the clinic's own look as data addresses for its trial page: its home page picture and its logo (files beside its file). */
    look: (slug: string): TrialLook => {
      const c = clinic(slug);
      const dir = d.home?.() ? path.join(d.home()!, "docs/clinics") : undefined;
      const read = (f?: string) => {
        if (!dir || !f || !/^[a-z0-9-]+\.(look|logo|team)\.webp$/.test(f)) return undefined;
        try {
          return `data:image/webp;base64,${fs.readFileSync(path.join(dir, f)).toString("base64")}`;
        } catch {
          return undefined;
        }
      };
      return { shot: read(c.brand?.shot), logo: read(c.brand?.logoFile) ?? c.brand?.logo, team: read(c.brand?.team) };
    },
    list: () => [...d.clinics().values()],
    /** the appointment invites: what waits to go out, their outcome, the calendar file (clinicAppointmentInvite.ts). */
    appt,
    /** the voice an accented clinic speaks with: the library voice found, or why the default speaks. */
    voiceOf: (c: Clinic) => (c.voiceAccent ? (setting(`eleven_voice_accent_${c.voiceAccent}`) ?? "looking") : c.voiceId ?? "default"),
    /** one scan per open of the call page, with the letter's code when the link carries one (?c=). */
    scan(slug: string, code: string | undefined, addr: string) {
      clinic(slug);
      const k = /^[A-Za-z0-9_-]{1,40}$/.test(code ?? "") ? code! : null;
      db.prepare("INSERT INTO clinic_scans (slug, code, visitor, at) VALUES (?, ?, ?, ?)").run(slug, k, visitorHash(addr), iso());
    },
    /** the page opened: the next call's link is made now (one per clinic, kept 10 minutes). */
    warm(slug: string, kind: ClinicCallKind = "reception") {
      const c = clinic(slug);
      // the two-agent demo: the rep's agent is made first, so the receptionist can hand over to it
      if (c.rep && kind === "reception") void salesFirst(c).then(() => door(c, kind).warm?.(clinicLang(c)));
      else void door(c, kind).warm?.(clinicLang(c));
    },
    /** a real clinic's receptionist answers only while its plan is on; our made-up demo clinics always do. */
    isOn: (slug: string) => !!clinic(slug).madeUp || !!clinic(slug).ours || inTry(clinic(slug), now()) || planOn(clinicPlan(db, slug)) || trialState(clinic(slug)).on,
    plan: (slug: string) => clinicPlan(db, slug),
    /** the clinic's private set-up link (its key is the credential); handed out on the owner's signed-in view. */
    setupLink: (slug: string) => `/api/public/clinic/${clinic(slug).slug}/puesta-en-marcha?k=${setupKey(secret(), slug)}`,
    validSetup: (slug: string, k: string) => validSetupKey(secret(), slug, k),
    /** the two-sided demo's private link: its key is the credential, on the console's own path. */
    demoLink: (slug: string) => `/api/public/clinic/${clinic(slug).slug}/demo?k=${demoKey(secret(), slug)}`,
    validDemo: (slug: string, k: unknown) => validDemoKey(secret(), slug, k),
    /** a trial clinic's magic link (its key is the credential), on the console's own path. */
    trialLink: (slug: string) => `/api/public/clinic/${clinic(slug).slug}/trial?k=${trialKey(secret(), slug)}`,
    /** a trial clinic's state: when its link was first opened and until when its free days run. */
    trial: (slug: string) => trialState(clinic(slug)),
    /** the magic link opened: the first open starts its free days. Throws 404 for a wrong key or a clinic without a trial. */
    openTrial(slug: string, k: string, o: { test?: boolean; addr?: string } = {}) {
      const c = clinic(slug);
      if (!c.trial || !validTrialKey(secret(), slug, k)) throw new VoiceError(404, "not_found", "This link is not valid.");
      db.prepare("INSERT INTO clinic_trials (slug, opened_at) VALUES (?, ?) ON CONFLICT(slug) DO NOTHING").run(slug, iso());
      db.prepare("INSERT INTO clinic_trial_opens (slug, test, visitor, at) VALUES (?, ?, ?, ?)").run(slug, o.test ? 1 : 0, visitorHash(o.addr ?? ""), iso());
      d.onTrialOpen?.(c, { test: !!o.test });
      return trialState(c);
    },
    /** before the real send: a trial starts from zero, its first open, its free days and every count
     * (opens, calls with their text, bookings, scans, customers, follow-up tasks) cleared. Only a trial clinic with no
     * plan: a clinic that pays is never reset. Returns what it removed. */
    trialCounts,
    resetTrial(slug: string) {
      const c = clinic(slug);
      if (!c.trial) throw new VoiceError(400, "not_trial", `${slug} is not a trial clinic.`);
      if (planOn(clinicPlan(db, slug))) throw new VoiceError(409, "has_plan", `${slug} has a plan: its counts are kept.`);
      const has = (t: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
      const before = trialCounts(slug);
      db.transaction(() => {
        if (has("clinic_tickets")) db.prepare("DELETE FROM clinic_tickets WHERE slug = ?").run(slug);
        for (const t of ["clinic_setup", "clinic_bookings", "clinic_scans", "clinic_customers", "clinic_trial_opens", "clinic_calls", "clinic_trials"])
          db.prepare(`DELETE FROM ${t} WHERE slug = ?`).run(slug);
      })();
      return { slug, removed: before, after: { ...trialCounts(slug), openedAt: trialState(c).openedAt } };
    },
    /** a trial clinic is reached only by its magic link until it has a plan: its plain pages answer 404. */
    hidden: (slug: string) => !!clinic(slug).trial && !planOn(clinicPlan(db, slug)),
    /** EpicDesk Clinic's chapters of one clinic: Agent, Customers, Calls, Training and the Monday briefing (clinicChapters.ts). */
    chapters(slug: string) {
      const c = clinic(slug);
      learner!.sweep();
      const lt = learningTrack(slug);
      const data = chaptersData(db, c, now(), clinicTabs(d.home?.()), c.voiceAccent ? (setting(`eleven_voice_accent_${c.voiceAccent}`) ?? "looking") : c.voiceId ?? "default", d.followUp?.tickets);
      return chaptersPage(c, { ...data, proposals: learn.pending(c.slug), learned: [...readLearnings(voiceAgentSlug(c.slug, "reception")).lines].reverse(), feedback: lt.feedback, protocol: lt.protocol, proof: lt.proof });
    },
    /** her proposals (pending first) and her approved Learnings, for the checks and the proof. */
    learnings(slug: string) {
      const c = clinic(slug);
      const agent = voiceAgentSlug(c.slug, "reception");
      return { slug, agent, pending: learn.pending(slug), proposals: learn.list(slug), learned: readLearnings(agent) };
    },
    /** a person's feedback on one call (the inbox's Give feedback): the event, and the learner woken (clinicLearner.ts). */
    feedback(call: string, b: { text: string; by?: string; voice?: boolean; slug?: string }) {
      const r = db.prepare("SELECT slug FROM clinic_calls WHERE id = ?").get(call) as { slug: string } | undefined;
      if (!r || (b.slug && b.slug !== r.slug)) throw new VoiceError(404, "no_call", "No such call.");
      try {
        return learner!.give(clinic(r.slug), call, b);
      } catch (e) {
        const x = e as { status?: number; code?: string; message: string };
        if (x.status) throw new VoiceError(x.status as 400, x.code ?? "error", x.message);
        throw e;
      }
    },
    /** her receptionist's instructions as ElevenLabs holds them now, and which of her Learnings they carry:
     * the read side, shown from the real copy, never from ours. */
    async livePrompt(slug: string) {
      const c = clinic(slug);
      const dr = door(c, "reception");
      if (!dr.live) throw new VoiceError(503, "no_live", "This door cannot read its agent back.");
      const l = await dr.live(clinicLang(c));
      const agent = voiceAgentSlug(c.slug, "reception");
      const at = l.prompt.search(/^# (What you learned|Lo que has aprendido)/m);
      return { slug, agent, agentId: l.agentId, readAt: iso(), chars: l.prompt.length, learnedBlock: at >= 0 ? l.prompt.slice(at).trim() : "", ...contextOf(agent, l.prompt, promptHash(l.prompt)) };
    },
    /** the whole learning track of one clinic: feedback, the event log, each call against her protocol, each learning's proof. */
    learningTrack: (slug: string) => learningTrack(slug),
    /** the practice's decision on one proposal: approve (with its text as edited), edit, or reject (clinicLearn.ts). */
    decideLearning: (id: string, b: { action: string; text?: string; by?: string; slug?: string }) => learn.decide(id, b, d.clinics().get(learn.get(id)?.slug ?? "")),
    /** the Monday briefing of one clinic: its last seven days, as lines and a caption (the home repo's briefing script sends it). */
    briefing(slug: string) {
      const c = clinic(slug);
      const w = clinicWeek(db, slug, now(), d.followUp?.tickets);
      return { slug, clinic: c.clinic, madeUp: !!c.madeUp, week: w, ...briefingLines(c, w), link: `/api/clinic-demo/chapters/${c.slug}#briefing` };
    },
    /** the objectives a set-up call has noted so far (written to the file only on the owner's yes). */
    noted: (id: string) => saved(id),
    async start(slug: string, addr: string, code?: string, kind: ClinicCallKind = "reception", k = "", o: { demo?: string } = {}) {
      const c = clinic(slug);
      // the two-sided demo: its private link's key opens both sides; boss mode only on a clinic that has one
      const demoOk = validDemoKey(secret(), slug, o.demo);
      if (kind === "boss" && (!c.boss || !demoOk)) throw new VoiceError(404, "not_found", "No boss mode for this clinic.");
      if (kind === "setup" && !validSetupKey(secret(), slug, k)) throw new VoiceError(404, "not_found", "Este enlace de puesta en marcha no es válido.");
      // the set-up call comes before the receptionist is on; only her own calls wait on the plan.
      // a trial clinic's own calls run on its magic link's key while its free days last
      if (kind !== "setup" && !demoOk && !c.madeUp && !c.ours && !inTry(c, now()) && !planOn(clinicPlan(db, slug)) && !trialOk(c, k))
        throw new VoiceError(409, "not_on", c.trial ? (trialState(c).openedAt && validTrialKey(secret(), slug, k) ? "The free days of this trial are over." : "This link is not valid.") : "La recepcionista de esta clínica aún no está activada.");
      const v = visitorHash(addr);
      const hourAgo = new Date(now() - 3_600_000).toISOString();
      const dayAgo = new Date(now() - 86_400_000).toISOString();
      // a set-up call counts only against set-up calls: its link's key and its own day cap bound it; boss mode calls
      // count apart too, so switching sides on the two-sided demo does not use up the patient side's calls
      const bucket = kind === "setup" ? "setup" : kind === "boss" ? "boss" : "call";
      const mine = (db.prepare("SELECT COUNT(*) n FROM clinic_calls WHERE visitor = ? AND started_at > ? AND (CASE WHEN kind = 'setup' THEN 'setup' WHEN kind = 'boss' THEN 'boss' ELSE 'call' END) = ?").get(v, hourAgo, bucket) as { n: number }).n;
      const enMsg = c.lang === "en";
      if (mine >= (demoOk ? DEMO_STARTS_PER_HOUR : CLINIC_STARTS_PER_HOUR)) throw new VoiceError(409, "too_many", enMsg ? "You have made several calls in a row. Please try again in an hour." : "Ha hecho varias llamadas seguidas. Vuelva a probar dentro de una hora.");
      const all = (db.prepare("SELECT COUNT(*) n FROM clinic_calls WHERE slug = ? AND started_at > ?").get(slug, dayAgo) as { n: number }).n;
      if (kind === "setup") {
        const setups = (db.prepare("SELECT COUNT(*) n FROM clinic_calls WHERE slug = ? AND kind = 'setup' AND started_at > ?").get(slug, dayAgo) as { n: number }).n;
        if (setups >= SETUP_CALLS_PER_DAY) throw new VoiceError(409, "day_full", "Hoy ya se han hecho todas las llamadas de puesta en marcha. Vuelva a probar mañana.");
      } else if (all >= (c.callsPerDay ?? 40)) throw new VoiceError(409, "day_full", enMsg ? "Today's calls are all taken. Please try again tomorrow." : "La demo ya ha atendido todas las llamadas de hoy. Vuelva a probar mañana.");
      const cap = clinicMonthCap(c);
      if (cap !== undefined && clinicMonthMinutes(db, slug, now()) + CLINIC_CALL_MAX_S / 60 > cap)
        throw new VoiceError(409, "month_cap", enMsg ? "This month's call minutes are all used. The receptionist answers again on the 1st." : "Los minutos de llamada de este mes se han agotado. La recepcionista vuelve a atender el día 1.");
      if (c.rep && kind === "reception") await salesFirst(c);
      const dr = door(c, kind);
      const link = await dr.link(clinicLang(c));
      const id = `cc_${crypto.randomBytes(12).toString("hex")}`;
      db.prepare("INSERT INTO clinic_calls (id, slug, started_at, visitor, code, kind) VALUES (?, ?, ?, ?, ?, ?)").run(id, slug, iso(), v, letterCode(code) ?? null, kind);
      // what her instructions carried at this call's start, read from the very prompt the door was built with
      const sp = specs.get(`${slug}|${kind}`);
      if (sp) learner!.recordContext(slug, id, contextOf(voiceAgentSlug(slug, sp.role), sp.prompt(), specHash(sp)));
      // and what the agent on ElevenLabs really holds, read back in the background (the call never waits on it)
      if (sp && dr.live)
        void dr
          .live(clinicLang(c))
          .then((l) => learner!.recordLive(slug, id, { at: iso(), agentId: l.agentId, ...contextOf(voiceAgentSlug(slug, sp.role), l.prompt, promptHash(l.prompt)) }))
          .catch((e) => learner!.recordLive(slug, id, { at: iso(), error: String((e as Error).message).slice(0, 160) }));
      return { call: id, signedUrl: link.signedUrl, ...(d.followUp ? { trace: d.followUp.traceUrl(slug, id) } : {}) };
    },
    /** one tool step of a live call; each step is kept on the call, so her rules can be judged from what the
     * tools really returned. */
    async tool(slug: string, id: string, name: string, args: Record<string, unknown>): Promise<{ result: string }> {
      const out = await this.toolStep(slug, id, name, args);
      try {
        learner!.recordTool(id, { name, args, result: String(out.result ?? ""), at: iso() });
      } catch (e) {
        console.warn(`clinic ${slug} call ${id}: tool step not kept: ${(e as Error).message.slice(0, 120)}`);
      }
      return out;
    },
    async toolStep(slug: string, id: string, name: string, args: Record<string, unknown>): Promise<{ result: string }> {
      const c = clinic(slug);
      const r = liveCall(slug, id);
      if (r.tools >= TOOLS_PER_CALL * (r.kind === "setup" ? 2 : 1)) return { result: "No puedo hacer más gestiones en esta llamada." };
      db.prepare("UPDATE clinic_calls SET tools = tools + 1 WHERE id = ?").run(id);
      if (r.kind === "setup") return setupTool(c, id, name, args);
      const en = c.lang === "en";
      const L = (es: string, e: string) => (en ? e : es);
      const s = (k: string) => String(args[k] ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
      const booked = () => (db.prepare("SELECT COUNT(*) n FROM clinic_bookings WHERE call_id = ?").get(id) as { n: number }).n;
      // a connected Google calendar: a time is free when one of the picked calendars is free for the whole visit
      const cal = d.calendar?.get(slug);
      const gcal = d.google ?? googleCalendar();
      const minutesOf = (svc: string) => c.services.find((x) => x.minutes && svc && plain(x.name).includes(plain(svc)))?.minutes ?? 30;
      const calFree = async (date: string, mins: number): Promise<{ slots: string[]; who: Map<string, string[]> } | undefined> => {
        if (!cal) return undefined;
        try {
          const from = Date.parse(`${date}T00:00:00Z`) - 3 * 3_600_000;
          const busy = await gcal.busy(cal.access, cal.calendars.map((x) => x.id), from, from + 30 * 3_600_000);
          const who = new Map<string, string[]>();
          const slots = freeSlots(c, date, taken(slug, date), now(), true).filter((hm) => {
            const f = freeCalendars(cal.calendars, busy, date, hm, mins, cal.tz);
            if (f.length) who.set(hm, f.map((x) => x.name));
            return f.length > 0;
          });
          return { slots, who };
        } catch (e) {
          console.error(`clinic ${slug} calendar: ${(e as Error).message}`);
          return undefined;
        }
      };
      // the clinic's own list with two or more people (its file's team): each keeps their own times, so a caller books
      // with the one they want (the owner's words: "can it support two different people? ... we have Carlos and we have Maria")
      const people = !cal ? (c.dentists ?? []).filter(Boolean) : [];
      const multi = people.length >= 2;
      const same = (n: string, want: string) => !!want && (plain(n).includes(plain(want)) || plain(want).includes(plain(n)));
      const ownFree = (date: string, skip?: string): { slots: string[]; who: Map<string, string[]> } => {
        const rows = (db.prepare("SELECT id, time, data FROM clinic_bookings WHERE slug = ? AND kind = 'appointment' AND date = ?").all(slug, date) as { id: string; time: string; data: string }[]).map((r) => ({ ...r, w: (JSON.parse(r.data || "{}") as { calendar?: string }).calendar }));
        const who = new Map<string, string[]>();
        const slots = freeSlots(c, date, new Set(), now(), true).filter((hm) => {
          // about half of each person's diary is taken already (the made-up fill, per person), less what was booked here
          const f = people.filter((pp) => crypto.createHash("sha256").update(`${c.slug}|${pp}|${date}|${hm}`).digest()[0] >= 128 && !rows.some((r) => r.id !== skip && r.time === hm && (!r.w || r.w === pp)));
          if (f.length) who.set(hm, f);
          return f.length > 0;
        });
        return { slots, who };
      };
      const named = (live: { who: Map<string, string[]> } | undefined, hms: string[]) => (live && (multi || (cal?.calendars.length ?? 0) > 1) ? hms.map((h) => `${h} (${(live.who.get(h) ?? []).join(L(" o ", " or "))})`) : hms);
      if (name === "free_slots") {
        const date = parseDay(s("day"), now());
        if (!date) return { result: L(`No he entendido el día "${s("day")}". Pide el día de la semana o la fecha.`, `I did not understand the day "${s("day")}". Ask for the weekday or the date.`) };
        if (date < madridToday(now()).iso) return { result: L("Ese día ya ha pasado. Pide otro día.", "That day has passed. Ask for another day.") };
        const live = (await calFree(date, 30)) ?? (multi ? ownFree(date) : undefined);
        let slots = live ? live.slots : freeSlots(c, date, taken(slug, date), now());
        const want = s("with");
        if (want && live) slots = slots.filter((hm) => (live.who.get(hm) ?? []).some((n) => same(n, want)));
        const part = fromEnglish(plain(s("part")));
        if (/tarde/.test(part)) slots = slots.filter((h) => h >= "14:00");
        else if (/manana/.test(part)) slots = slots.filter((h) => h < "14:00");
        if (!(c.hours[WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()]] ?? []).length) return { result: L(`El ${sayDate(date)} (${date}) la clínica está cerrada.`, `The practice is closed on ${sayDate(date, true)} (${date}).`) };
        if (!slots.length) return { result: L(`El ${sayDate(date)} (${date}) no queda ninguna hora libre${part ? ` por la ${part}` : ""}. Ofrece otro día.`, `Nothing free on ${sayDate(date, true)} (${date})${part ? ` in the ${s("part")}` : ""}. Offer another day.`) };
        const shown = named(live, slots.slice(0, 3)).join(", ");
        return { result: L(`${sayDate(date)} (${date}): horas libres ${shown}. Ofrece estas${live && multi ? ", con quién" : ""}.`, `${sayDate(date, true)} (${date}): free at ${shown}. Offer these${live && multi ? ", and with whom" : ""}.`) };
      }
      if (name === "find_customer" && remembers(c)) {
        const said = s("name");
        if (!said) return { result: L("Falta el nombre. Pregúntelo una vez y vuelva a llamar a find_customer.", "The name is missing. Ask for it once and call find_customer again.") };
        const k = knowCaller(db, slug, id, said);
        if (!k) return { result: L("No he entendido el nombre. Siga atendiendo sin él.", "I could not read that name. Carry on without it.") };
        return { result: callerRecord(db, slug, k.key, said, id, !k.known, madridToday(now()).iso, en, !c.madeUp) };
      }
      if (name === "book_appointment") {
        if (booked() >= BOOKINGS_PER_CALL) return { result: L("En una llamada de demostración se reservan como mucho tres citas.", "A demo call books three appointments at most.") };
        const date = /^\d{4}-\d{2}-\d{2}$/.test(s("date")) ? s("date") : parseDay(s("date"), now());
        const time = (s("time").match(/^(\d{1,2})[:.h ]?(\d{2})?/) ?? []).slice(1);
        const hm = time[0] ? `${time[0].padStart(2, "0")}:${time[1] ?? "00"}` : "";
        if (!date || !hm || !s("name")) return { result: L("Faltan el nombre, la fecha o la hora. Pídelos y vuelve a llamar a book_appointment.", "The name, date or time is missing. Ask for it and call book_appointment again.") };
        const mins = minutesOf(s("service"));
        const live = (await calFree(date, mins)) ?? (multi ? ownFree(date) : undefined);
        const wantWho = s("with") || s("dentist");
        if (live && wantWho && live.slots.includes(hm) && !(live.who.get(hm) ?? []).some((n) => same(n, wantWho)))
          return { result: L(`${wantWho} no está libre a las ${hm} del ${sayDate(date)}. A esa hora: ${(live.who.get(hm) ?? []).join(" o ")}. Llama a free_slots con with y ofrece otra hora.`, `${wantWho} is not free at ${hm} on ${sayDate(date, true)}. Free then: ${(live.who.get(hm) ?? []).join(" or ")}. Call free_slots with "with" and offer another time.`) };
        if (!(live ? live.slots : freeSlots(c, date, taken(slug, date), now())).includes(hm)) return { result: L(`Las ${hm} del ${sayDate(date)} no están libres. Llama a free_slots y ofrece otra hora.`, `${hm} on ${sayDate(date, true)} is not free. Call free_slots and offer another time.`) };
        // into the first picked calendar free at that time (the person asked for, when the caller named one)
        let withWhom = "";
        let ev: { event: string; calendarId: string } | undefined;
        if (live && multi) withWhom = (wantWho && (live.who.get(hm) ?? []).find((n) => same(n, wantWho))) || (live.who.get(hm) ?? [])[0] || "";
        else if (live && cal) {
          const names = live.who.get(hm) ?? [];
          const want = plain(s("with") || s("dentist") || "");
          const name = (want && names.find((n) => plain(n).includes(want) || want.includes(plain(n)))) || names[0];
          const pick = cal.calendars.find((x) => x.name === name);
          if (pick) {
            try {
              const made = await gcal.insert(cal.access, pick.id, { summary: `${s("service") || L("Cita", "Appointment")}: ${s("name")}`, description: L(`Reservada por ${c.receptionist ?? "la recepcionista"} en una llamada.`, `Booked by ${c.receptionist ?? "the receptionist"} on a call.`), date, time: hm, minutes: mins, tz: cal.tz });
              withWhom = pick.name;
              ev = { event: made.id, calendarId: pick.id };
            } catch (e) {
              console.error(`clinic ${slug} calendar insert: ${(e as Error).message}`);
              return { result: L("No he podido escribir en la agenda. Pide disculpas, toma su nombre y teléfono con file_ticket y di que la clínica le confirma la hora.", "I could not write to the calendar. Apologise, take their name and phone with file_ticket, and say the practice will confirm the time.") };
            }
          }
        }
        db.prepare("INSERT INTO clinic_bookings (id, call_id, slug, kind, date, time, data, at) VALUES (?, ?, ?, 'appointment', ?, ?, ?, ?)").run(
          `cb_${crypto.randomBytes(6).toString("hex")}`,
          id,
          slug,
          date,
          hm,
          JSON.stringify({ name: s("name"), service: s("service"), minutes: mins, ...(withWhom ? { calendar: withWhom } : {}), ...(ev ?? {}) }),
          iso(),
        );
        // the booking points at the practice's own record of that name when it has one; a call never makes a record
        if (remembers(c) && !r.customer) knowCaller(db, slug, id, s("name"));
        const con = withWhom ? L(` con ${withWhom}`, ` with ${withWhom}`) : "";
        return { result: L(`Reservado: ${s("service") || "cita"} para ${s("name")}${con}, el ${sayDate(date)} a las ${hm}. Confírmalo en una frase.`, `Booked: ${s("service") || "appointment"} for ${s("name")}${con}, ${sayDate(date, true)} at ${hm}. Confirm it in one sentence.`) };
      }
      // the owner's words (3 Dec 2026: "which tools are available to this lady? ... The calendar seems to be something that
      // I need to be able to do"): an appointment is moved, never only noted, in the clinic's Google calendar when it is
      // connected (one she booked, or one the practice put in itself), else in the clinic's own list
      if (name === "move_appointment") {
        const dayOf = (k: string) => (/^\d{4}-\d{2}-\d{2}$/.test(s(k)) ? s(k) : parseDay(s(k), now()));
        const hmOf = (k: string) => {
          const t = (s(k).match(/^(\d{1,2})[:.h ]?(\d{2})?/) ?? []).slice(1);
          return t[0] ? `${t[0].padStart(2, "0")}:${t[1] ?? "00"}` : "";
        };
        const who = s("name");
        const from = dayOf("date");
        const to = dayOf("new_date");
        const hm = hmOf("new_time");
        if (!who || !from || !to || !hm) return { result: L("Faltan el nombre, el día de la cita actual o el nuevo día y hora. Pídelos y vuelve a llamar a move_appointment.", "The name, the day of the appointment they have, or the new day and time is missing. Ask for it and call move_appointment again.") };
        if (to < madridToday(now()).iso) return { result: L("Ese día ya ha pasado. Pide otro día.", "That day has passed. Ask for another day.") };
        const was = hmOf("time");
        const mine = (db.prepare("SELECT id, time, data FROM clinic_bookings WHERE slug = ? AND kind = 'appointment' AND date = ? ORDER BY at").all(slug, from) as { id: string; time: string; data: string }[])
          .map((b) => ({ ...b, d: JSON.parse(b.data || "{}") as { name?: string; service?: string; calendar?: string; event?: string; calendarId?: string } }))
          .find((b) => b.d.name && (plain(b.d.name).includes(plain(who)) || plain(who).includes(plain(b.d.name))) && (!was || b.time === was));
        const mins = minutesOf(mine?.d.service ?? "");
        // the appointment in the connected calendar: the event she booked, else one whose text names the caller that day
        let target: { calendarId: string; event: string; name: string; time: string; minutes: number; summary: string } | undefined;
        if (cal) {
          try {
            if (mine?.d.event && mine.d.calendarId) {
              target = { calendarId: mine.d.calendarId, event: mine.d.event, name: mine.d.calendar ?? "", time: mine.time, minutes: mins, summary: `${mine.d.service || L("Cita", "Appointment")}: ${mine.d.name}` };
            } else {
              const a = zonedMs(from, "00:00", cal.tz);
              for (const p of cal.calendars) {
                const hit = (await gcal.find(cal.access, p.id, who, a, a + 86_400_000)).find((x) => !was || hhmm(x.start, cal.tz) === was);
                if (hit) {
                  target = { calendarId: p.id, event: hit.id, name: p.name, time: hhmm(hit.start, cal.tz), minutes: Math.max(15, Math.round((hit.end - hit.start) / 60_000)), summary: hit.summary };
                  break;
                }
              }
            }
          } catch (e) {
            console.error(`clinic ${slug} calendar find: ${(e as Error).message}`);
            return { result: L("No he podido leer la agenda. Pide disculpas, apunta el cambio con file_ticket y di que la clínica le confirma la hora.", "I could not read the calendar. Apologise, note the change with file_ticket, and say the practice will confirm the time.") };
          }
        }
        if (!mine && !target) return { result: L(`No encuentro ninguna cita de ${who} el ${sayDate(from)}. Pregunta una vez el día de su cita; si no aparece, apúntalo con file_ticket.`, `I cannot find an appointment for ${who} on ${sayDate(from, true)}. Ask once for the day it is on; if it still is not there, note it with file_ticket.`) };
        // the new time must be free in that same calendar (her own list when none is connected); its own old time does not count
        if (target && cal) {
          try {
            const a = zonedMs(to, hm, cal.tz);
            const b = a + target.minutes * 60_000;
            const busy = (await gcal.busy(cal.access, [target.calendarId], a - 3_600_000, b + 3_600_000)).get(target.calendarId) ?? [];
            const self = from === to ? zonedMs(from, target.time, cal.tz) : -1;
            const open = (c.hours[WEEKDAYS[new Date(`${to}T12:00:00Z`).getUTCDay()]] ?? []).length > 0 && freeSlots(c, to, new Set(), now(), true).includes(hm);
            if (!open || busy.some((x) => x.start < b && x.end > a && x.start !== self)) return { result: L(`Las ${hm} del ${sayDate(to)} no están libres. Llama a free_slots para ese día y ofrece otra hora.`, `${hm} on ${sayDate(to, true)} is not free. Call free_slots for that day and offer another time.`) };
            await gcal.move(cal.access, target.calendarId, target.event, { date: to, time: hm, minutes: target.minutes, tz: cal.tz });
          } catch (e) {
            console.error(`clinic ${slug} calendar move: ${(e as Error).message}`);
            return { result: L("No he podido cambiar la cita en la agenda. Pide disculpas, apunta el cambio con file_ticket y di que la clínica le confirma la hora.", "I could not move it in the calendar. Apologise, note the change with file_ticket, and say the practice will confirm the time.") };
          }
        } else if (multi && mine) {
          const who = (s("with") && people.find((n) => same(n, s("with")))) || mine.d.calendar || "";
          const f = ownFree(to, mine.id).who.get(hm) ?? [];
          if (!(who ? f.includes(who) : f.length)) return { result: L(`Las ${hm} del ${sayDate(to)} no están libres${who ? ` con ${who}` : ""}. Llama a free_slots para ese día y ofrece otra hora.`, `${hm} on ${sayDate(to, true)} is not free${who ? ` with ${who}` : ""}. Call free_slots for that day and offer another time.`) };
          mine.d.calendar = who || f[0];
        } else {
          const t = taken(slug, to);
          if (from === to && mine) t.delete(mine.time);
          if (!freeSlots(c, to, t, now()).includes(hm)) return { result: L(`Las ${hm} del ${sayDate(to)} no están libres. Llama a free_slots para ese día y ofrece otra hora.`, `${hm} on ${sayDate(to, true)} is not free. Call free_slots for that day and offer another time.`) };
        }
        if (mine) db.prepare("UPDATE clinic_bookings SET date = ?, time = ?, data = ? WHERE id = ?").run(to, hm, JSON.stringify({ ...mine.d, movedFrom: `${from} ${mine.time}`, movedBy: id }), mine.id);
        else
          db.prepare("INSERT INTO clinic_bookings (id, call_id, slug, kind, date, time, data, at) VALUES (?, ?, ?, 'appointment', ?, ?, ?, ?)").run(
            `cb_${crypto.randomBytes(6).toString("hex")}`,
            id,
            slug,
            to,
            hm,
            JSON.stringify({ name: who, service: target!.summary, calendar: target!.name, event: target!.event, calendarId: target!.calendarId, movedFrom: `${from} ${target!.time}`, movedBy: id }),
            iso(),
          );
        const whom = target?.name || mine?.d.calendar || "";
        const con = whom ? L(` con ${whom}`, ` with ${whom}`) : "";
        const old = mine?.time ?? target!.time;
        return { result: L(`Cambiada: la cita de ${who}${con} pasa del ${sayDate(from)} a las ${old} al ${sayDate(to)} a las ${hm}. Confírmalo en una frase.`, `Moved: ${who}'s appointment${con} from ${sayDate(from, true)} at ${old} to ${sayDate(to, true)} at ${hm}. Confirm it in one sentence.`) };
      }
      // the invite of the appointment made or moved on this call, by email and WhatsApp, to an owner's own address only
      if (name === "send_invite") {
        const last = (db.prepare("SELECT id, data FROM clinic_bookings WHERE slug = ? AND kind = 'appointment' AND (call_id = ? OR data LIKE ?) ORDER BY at DESC").all(slug, id, `%"movedBy":"${id}"%`) as { id: string; data: string }[])[0];
        if (!last) return { result: L("Aún no hay ninguna cita reservada o cambiada en esta llamada. Resérvala primero y después llama a send_invite.", "No appointment was booked or moved on this call yet. Book it first, then call send_invite.") };
        const email = saidEmail(s("email"));
        if (!email) return { result: L("Falta su email o no lo he entendido. Pídelo una vez, deletreado si hace falta, y vuelve a llamar a send_invite.", "Their email is missing or I could not read it. Ask once, spelled out if needed, and call send_invite again.") };
        if (appt.perCall(id) >= INVITES_PER_CALL) return { result: L("Ya se han enviado las invitaciones de esta llamada.", "The invites of this call were sent already.") };
        if (!ownerAddress(email, inviteOwners())) return { result: L("Esta clínica aún no envía invitaciones por email a pacientes. Di en una frase que la clínica le confirmará la cita por mensaje.", "This practice does not send email invites to callers yet. Say in one sentence that the practice will confirm the appointment by message.") };
        const wa = !!s("phone") || /^(s[ií]|yes|true)$/i.test(s("whatsapp"));
        appt.queue({ slug, call: id, booking: last.id, email, whatsapp: wa, at: iso() });
        return { result: L(`Enviado: la invitación va a ${email}${wa ? " y por WhatsApp" : ""} en menos de un minuto, con un enlace para añadirla a su calendario. Dilo en una frase.`, `Sent: the invite goes to ${email}${wa ? " and by WhatsApp" : ""} within a minute, with a link to add it to their calendar. Say so in one sentence.`) };
      }
      if (name === LEARN_TOOL && !c.ours) return { result: learn.propose(c, id, args) };
      if (name === "file_ticket") {
        if (!d.followUp) return { result: L("No puedo apuntar pendientes ahora. Di que llamen a la clínica en horario de recepción.", "I cannot note tasks right now. Ask them to ring the practice during opening hours.") };
        const t = d.followUp.file(c, id, { need: s("need"), who: s("who"), contact: s("contact") });
        return { result: en ? `Noted for the team. Promise exactly this, in English: the practice will get back to them within ${c.followUpDays ?? 1} working day${(c.followUpDays ?? 1) === 1 ? "" : "s"}. (Its note: ${t.result})` : t.result };
      }
      // the rep's open question is ours to answer, never the clinic's promise to itself
      if (name === "note_for_team" && c.sales) {
        if (!d.followUp) return { result: "Say the team will cover it on the call." };
        d.followUp.file({ ...c, clinic: `The ${c.sales.company} team` }, id, { need: s("need"), who: "clinic", contact: s("contact") });
        return { result: `Noted for the ${c.sales.company} team. Say in one sentence that the team will answer it within one working day, on the call or by email. Do not name the practice as the one getting back.` };
      }
      if (name === "qualify_lead" && c.sales) {
        if ((db.prepare("SELECT COUNT(*) n FROM clinic_bookings WHERE call_id = ? AND kind = 'lead'").get(id) as { n: number }).n)
          return { result: L("Ya está anotado. Si la persona ya se ha despedido, despídete en una frase sin preguntar nada y llama a end_call; si no, sigue la conversación.", "Already noted. If they have said goodbye, say goodbye in one sentence without asking anything and call end_call; if not, carry on.") };
        const lead = { who: whoAnswered(s("who")), clinic: s("clinic"), city: s("city"), asks: s("asks"), needs: s("needs"), answer: s("answer"), code: r.code ?? undefined };
        db.prepare("INSERT INTO clinic_bookings (id, call_id, slug, kind, data, at) VALUES (?, ?, ?, 'lead', ?, ?)").run(`cb_${crypto.randomBytes(6).toString("hex")}`, id, slug, JSON.stringify(lead), iso());
        // a trial clinic's own call stays in the console (its calls view); routing it to its shortlist card comes next
        if (!c.trial) void d.leads?.land({ call: id, day: madridToday(now()).iso, ...lead, demo: !!c.madeUp });
        return { result: L("Anotado para el equipo. No lo menciones. Si la persona se ha despedido, di solo una frase de despedida sin ninguna pregunta y llama a end_call ya. Si no, sigue la conversación.", "Noted for the team. Do not mention it. If they have said goodbye, say only one goodbye sentence with no question and call end_call now. If not, carry on.") };
      }
      if (name === "book_follow_up" && c.sales) {
        if (booked() >= BOOKINGS_PER_CALL) return { result: L("Ya está apuntado. Confírmalo en una frase; si ya se ha despedido, despídete sin preguntar nada y llama a end_call.", "Already noted. Confirm it in one sentence; if they have said goodbye, say goodbye without asking anything and call end_call.") };
        if (!s("name") || !s("contact")) return { result: L("Faltan su nombre o un teléfono o email. Si la persona sigue en la conversación, pídelo una vez. Si ya se ha despedido, no lo pidas: despídete en una frase y llama a end_call.", "Their name or a phone or email is missing. If they are still talking with you, ask once. If they have said goodbye, do not ask: say goodbye in one sentence and call end_call.") };
        db.prepare("INSERT INTO clinic_bookings (id, call_id, slug, kind, data, at) VALUES (?, ?, ?, 'follow_up', ?, ?)").run(
          `cb_${crypto.randomBytes(6).toString("hex")}`,
          id,
          slug,
          JSON.stringify({ name: s("name"), clinic: s("clinic"), contact: s("contact"), when: s("when"), needs: s("needs") }),
          iso(),
        );
        // a follow-up without what the clinic needs leaves the team guessing: ask it once, note it in qualify_lead
        if (!s("needs"))
          return { result: L(`Apuntado: el equipo de ${c.sales.company} llamará a ${s("name")}. Confírmalo en una frase. Falta lo que necesita su clínica: si ya te lo dijo, anótalo ya con qualify_lead sin preguntar; si no y la persona sigue en la conversación, pregúntale una sola vez qué le gustaría resolver en su clínica y con su respuesta llama a qualify_lead. Si ya se ha despedido, no preguntes: despídete y llama a end_call.`, `Noted: the ${c.sales.company} team will be in touch with ${s("name")}. Confirm it in one sentence. What their clinic needs is missing: if they already said it, note it now with qualify_lead without asking; if not and they are still talking with you, ask once what they would like to sort out at their clinic and with their answer call qualify_lead. If they have said goodbye, do not ask: say goodbye and call end_call.`) };
        return { result: L(`Apuntado: el equipo de ${c.sales.company} llamará a ${s("name")} (${s("clinic")})${s("when") ? `, ${s("when")}` : ""}. Confírmalo en una frase.`, `Noted: the ${c.sales.company} team will be in touch with ${s("name")} (${s("clinic")})${s("when") ? `, ${s("when")}` : ""}. Confirm it in one sentence.`) };
      }
      return { result: `No conozco la herramienta ${name}.` };
    },
    /** her server tool step: ElevenLabs posts it to this clinic's hook with this clinic's key. The call is the
     * one the page opened for this conversation; with no page (a phone line, ElevenLabs' own test call) the first step
     * opens the call's own record, its caller kept only as a hash. */
    async hook(slug: string, key: string, name: string, body: Record<string, unknown>): Promise<{ result: string }> {
      clinic(slug);
      const want = hookKey(slug);
      if (!key || key.length !== want.length || !crypto.timingSafeEqual(Buffer.from(key), Buffer.from(want))) throw new VoiceError(403, "bad_key", "Not this clinic's key.");
      const { conversation_id, caller, role, ...args } = body;
      const conv = String(conversation_id ?? "").trim();
      if (!CONV_ID.test(conv)) throw new VoiceError(400, "no_conversation", "conversation_id missing");
      const phone = String(caller ?? "").replace(/[^\d+]/g, "").slice(0, 20);
      const find = () => db.prepare("SELECT id FROM clinic_calls WHERE slug = ? AND conv = ? ORDER BY started_at DESC LIMIT 1").get(slug, conv) as { id: string } | undefined;
      let r = find();
      // a web call's page names its conversation as it connects; a step that comes first waits for it a moment
      for (let t = 0; !r && !phone && t < HOOK_BIND_WAIT_MS; t += 250) {
        await new Promise((ok) => setTimeout(ok, 250));
        r = find();
      }
      if (!r) {
        const id = `cc_${crypto.randomBytes(12).toString("hex")}`;
        db.prepare("INSERT INTO clinic_calls (id, slug, started_at, visitor, code, kind, conv, via) VALUES (?, ?, ?, ?, NULL, ?, ?, 'phone')").run(id, slug, iso(), visitorHash(phone ? `phone|${phone}` : `eleven|${conv}`), role === "sales" ? "sales" : "reception", conv);
        r = { id };
      }
      return this.tool(slug, r.id, name, args);
    },
    /** where her server tools post for this clinic and agent, with its key (tests, the server-only test call script). */
    toolHook: (slug: string, role: string = "reception") => toolHook(slug, role),
    /** the page names the ElevenLabs conversation of the call it opened, so her server tool steps land on that call. */
    bind(slug: string, id: string, conv: string) {
      if (!CONV_ID.test(conv)) throw new VoiceError(400, "validation_error", "conversation");
      const r = liveCall(slug, id);
      if (!r.conv) db.prepare("UPDATE clinic_calls SET conv = ? WHERE id = ?").run(conv, id);
      return { bound: true };
    },
    /** every ended receptionist call of the last days not yet judged against her protocol is judged now (at
     * start and hourly, so calls made before the check existed get a result too). Returns how many. */
    judgeCalls(days = 2): number {
      const since = new Date(now() - days * 86_400_000).toISOString();
      const rows = db.prepare("SELECT id, slug FROM clinic_calls WHERE kind = 'reception' AND protocol IS NULL AND transcript IS NOT NULL AND ended_at IS NOT NULL AND started_at >= ?").all(since) as { id: string; slug: string }[];
      let n = 0;
      for (const r of rows) if (judge(r.slug, r.id)) n++;
      return n;
    },
    /** a phone call has no page to send its text: once ElevenLabs says it is over, its record is closed with the text
     * ElevenLabs kept (7 days there; here as long as every clinic call). A web call whose page never said it
     * ended (the tab was killed, the end lost on the way) is read back the same way once past its longest life: closed
     * with ElevenLabs' record when the page had named its conversation, else as failed, never connected. Returns how many
     * were closed. */
    async readBackPhone(): Promise<number> {
      const webDone = (r: { kind: string; started_at: string }) => now() - Date.parse(r.started_at) > (r.kind === "setup" ? CLINIC_SETUP_MAX_S * 1000 + 60_000 : CALL_LIVE_MS);
      const open = (
        db.prepare("SELECT id, slug, conv, started_at, via, kind FROM clinic_calls WHERE ended_at IS NULL AND ((via = 'phone' AND conv IS NOT NULL) OR via = 'web')").all() as { id: string; slug: string; conv: string | null; started_at: string; via: string; kind: string }[]
      ).filter((r) => r.via === "phone" || webDone(r));
      const read =
        d.conversation ??
        (async (id: string) => {
          const k = await d.key();
          if (!k) return undefined;
          const r = await fetch(`https://api.elevenlabs.io/v1/convai/conversations/${encodeURIComponent(id)}`, { headers: { "xi-api-key": k }, signal: AbortSignal.timeout(20_000) });
          return r.ok ? r.json() : undefined;
        });
      let n = 0;
      for (const r of open) {
        try {
          if (!r.conv) {
            // the page opened the call and never named a conversation: the line never came up
            this.end(r.slug, r.id, { reason: "failed: never connected", transcript: [] });
            n++;
            continue;
          }
          const conv = (await read(r.conv)) as any;
          const st = String(conv?.status ?? "");
          const over = /^(done|failed)$/.test(st);
          if (!over && now() - Date.parse(r.started_at) < 2 * CALL_LIVE_MS) continue;
          const lines = ((conv?.transcript ?? []) as any[])
            .map((m) => ({ who: m?.role === "user" ? "caller" : "voice", text: typeof m?.message === "string" ? (m.role === "user" ? m.message.trim() : withoutAudioTags(m.message)) : "" }))
            .filter((l) => l.text);
          const reason = r.via === "phone" ? (over ? "phone" : "phone_unread") : st === "done" ? "read_back" : st === "failed" ? "failed: ElevenLabs" : "failed: page lost";
          this.end(r.slug, r.id, { reason, transcript: lines });
          n++;
        } catch (e) {
          console.warn(`clinic phone call ${r.id}: text not read back: ${(e as Error).message.slice(0, 120)}`);
        }
      }
      return n;
    },
    end(slug: string, id: string, b: { reason?: string; transcript?: { who: string; text: string }[] }) {
      const r = db.prepare("SELECT * FROM clinic_calls WHERE id = ? AND slug = ?").get(id, slug) as any;
      if (!r) throw new VoiceError(404, "no_call", "No existe esa llamada.");
      if (r.ended_at) return { ended: true };
      const t = (b.transcript ?? []).slice(0, 200).map((l) => ({ who: l.who === "voice" ? "voice" : "caller", text: l.text.slice(0, 1000) }));
      db.prepare("UPDATE clinic_calls SET ended_at = ?, reason = ?, transcript = ? WHERE id = ?").run(iso(), (b.reason ?? "ended").slice(0, 40), JSON.stringify(t), id);
      // judged against her protocol once, as it ends (the wheel reads the result for its alert)
      try {
        judge(slug, id);
      } catch (e) {
        console.warn(`clinic ${slug} call ${id}: protocol not judged: ${(e as Error).message.slice(0, 120)}`);
      }
      // a call opened from a letter always lands as a lead: what the caller asked, from the call's text, when the rep
      // never qualified it (the caller hung up first, the line dropped)
      const qualified = (db.prepare("SELECT COUNT(*) n FROM clinic_bookings WHERE call_id = ? AND kind = 'lead'").get(id) as { n: number }).n > 0;
      if (r.code && !qualified && d.leads) {
        const lead = { who: "no lo dijo", asks: questionsIn(t), needs: "", answer: t.some((l) => l.who === "caller") ? `colgó sin decirlo (${(b.reason ?? "ended").slice(0, 20)})` : "no habló", code: r.code as string };
        db.prepare("INSERT INTO clinic_bookings (id, call_id, slug, kind, data, at) VALUES (?, ?, ?, 'lead', ?, ?)").run(`cb_${crypto.randomBytes(6).toString("hex")}`, id, slug, JSON.stringify({ ...lead, fromEnd: true }), iso());
        void d.leads.land({ call: id, day: madridToday(now()).iso, ...lead, demo: !!d.clinics().get(slug)?.madeUp });
      }
      return { ended: true };
    },
    /** the caller's trace: the call and its tickets, only with the call's own key. */
    trace(slug: string, id: string, k: string) {
      const c = clinic(slug);
      if (!d.followUp || !d.followUp.validTrace(id, k)) throw new VoiceError(404, "no_call", "No existe esa llamada.");
      const r = db.prepare("SELECT * FROM clinic_calls WHERE id = ? AND slug = ?").get(id, slug) as any;
      if (!r) throw new VoiceError(404, "no_call", "No existe esa llamada.");
      return { clinic: c, call: { startedAt: r.started_at, endedAt: r.ended_at, transcript: r.transcript ? JSON.parse(r.transcript) : [] }, tickets: d.followUp.tickets(slug, id) };
    },
    /** each customer clinic's call minutes this month against its cap (made-up and our own clinics have none). */
    caps() {
      const t = now();
      return [...d.clinics().values()].map((c) => {
        const cap = clinicMonthCap(c);
        const used = clinicMonthMinutes(db, c.slug, t);
        return { slug: c.slug, customer: cap !== undefined, capMinutes: cap ?? null, usedMinutes: used, stopped: cap !== undefined && used + CLINIC_CALL_MAX_S / 60 > cap, over: cap !== undefined && used > cap };
      });
    },
    /** the owner's view: the calls with their text and bookings, newest first. */
    calls(limit = 50) {
      const rows = db.prepare("SELECT * FROM clinic_calls ORDER BY started_at DESC LIMIT ?").all(Math.min(limit, 200)) as any[];
      return rows.map((r) => ({
        id: r.id,
        slug: r.slug,
        code: r.code ?? undefined,
        startedAt: r.started_at,
        endedAt: r.ended_at,
        reason: r.reason,
        kind: r.kind ?? "reception",
        ...(r.kind === "setup" ? { objectives: saved(r.id) } : {}),
        transcript: r.transcript ? JSON.parse(r.transcript) : [],
        bookings: (db.prepare("SELECT kind, date, time, data, at FROM clinic_bookings WHERE call_id = ? ORDER BY at").all(r.id) as any[]).map((b) => ({ ...b, data: JSON.parse(b.data) })),
        tickets: d.followUp ? d.followUp.tickets(r.slug, r.id) : [],
      }));
    },
  };
}
export type ClinicDemo = ReturnType<typeof createClinicDemo>;

/**
 * A voice with this accent from the ElevenLabs voice library, added once to the account: only a voice open to every plan
 * and billed at the normal rate (no custom price), so it costs nothing beyond the call's usual minutes. Undefined when
 * none fits; the clinic then keeps the default voice.
 */
export async function findAccentVoice(key: () => Promise<string | undefined>, accent: string, lang: CallLang, f: typeof fetch = fetch): Promise<{ id: string; name: string } | undefined> {
  const k = await key();
  if (!k) throw new Error("no ElevenLabs key");
  const get = async (p: string, init: RequestInit = {}) => {
    const r = await f(`https://api.elevenlabs.io${p}`, { ...init, headers: { "xi-api-key": k, ...(init.body ? { "content-type": "application/json" } : {}) }, signal: AbortSignal.timeout(20_000) });
    const j = (await r.json().catch(() => ({}))) as any;
    if (!r.ok) throw new Error(`ElevenLabs ${r.status}: ${String(j?.detail?.message ?? j?.detail?.status ?? "").slice(0, 100)}`);
    return j;
  };
  const ours = `Clinic receptionist · ${accent}`;
  const mine = await get(`/v1/voices?show_legacy=false`).catch(() => ({ voices: [] }));
  const kept = ((mine?.voices ?? []) as any[]).find((v) => v?.name === ours);
  if (kept?.voice_id) return { id: kept.voice_id, name: ours };
  const pick = (vs: any[]) =>
    vs.find((v) => v?.voice_id && v?.public_owner_id && v.free_users_allowed !== false && !(Number(v.rate) > 1) && v.category !== "famous" && /conversational|customer|narrat|social|informative/i.test(`${v.use_case ?? ""} ${v.descriptive ?? ""}`)) ??
    vs.find((v) => v?.voice_id && v?.public_owner_id && v.free_users_allowed !== false && !(Number(v.rate) > 1) && v.category !== "famous");
  const q = (gender: string) => `/v1/shared-voices?accent=${encodeURIComponent(accent)}&language=${lang}&gender=${gender}&page_size=50&sort=cloned_by_count`;
  const v = pick((await get(q("female")))?.voices ?? []) ?? pick((await get(q("male")))?.voices ?? []);
  if (!v) return undefined;
  const added = await get(`/v1/voices/add/${encodeURIComponent(v.public_owner_id)}/${encodeURIComponent(v.voice_id)}`, { method: "POST", body: JSON.stringify({ new_name: ours }) });
  return added?.voice_id ? { id: added.voice_id, name: `${ours} (${String(v.name ?? "").slice(0, 40)})` } : undefined;
}

// ---------- routes ----------

const peerOf = (c: Context): string | undefined => (c.env as any)?.incoming?.socket?.remoteAddress;
const toolIn = z.object({ name: z.string().min(1).max(40), args: z.record(z.unknown()).optional() });
const endIn = z.object({ reason: z.string().max(40).optional(), transcript: z.array(z.object({ who: z.string().max(10), text: z.string().max(4000) })).max(400).optional() });

/** GET /api/public/clinic/<slug> (the page), its call routes (open, routeScope.ts), and the owner's GET /api/clinic-demo/calls. */
/**
 * `invites` puts the demo clinics behind invites for visits from the internet (clinicInvites.ts): the page shows the email
 * box until its link carries a valid invite (?i=), and a call starts only with that invite or a posted letter's code.
 */
export function mountClinicDemo(api: Hono, demo: ClinicDemo, o: { invites?: Invites; letterOk?: (code: string) => boolean } = {}) {
  const needsInvite = (c: Context, cl: Clinic) => !!o.invites && gated(cl) && fromInternet((h) => c.req.header(h));
  const letterOk = (code: unknown) => typeof code === "string" && !!code && !!o.letterOk?.(code);
  const hits = new Map<string, number[]>();
  const limited = (c: Context) => {
    // her server tool steps all come from ElevenLabs' few addresses: they count per clinic, with room for many calls
    const hook = HOOK_PATH.exec(c.req.path);
    const a = (hook ? `hook|${hook[1]}|` : "") + clientAddress(peerOf(c), (h) => c.req.header(h));
    const t = Date.now();
    const recent = (hits.get(a) ?? []).filter((x) => t - x < 60_000);
    recent.push(t);
    hits.set(a, recent);
    if (hits.size > 5000) hits.clear();
    return recent.length > (hook ? HOOK_PER_MINUTE : 40);
  };
  const pub = (fn: (c: Context, slug: string) => Promise<Response> | Response) => async (c: Context) => {
    c.header("cache-control", "no-store");
    c.header("x-robots-tag", "noindex");
    if (limited(c)) return c.json({ error: { code: "too_many", message: "Demasiadas peticiones, espere un minuto." } }, 429);
    try {
      return await fn(c, c.req.param("slug") ?? "");
    } catch (e) {
      if (e instanceof VoiceError) return c.json({ error: { code: e.code, message: e.message } }, e.code === "too_many" || e.code === "day_full" ? 429 : e.status);
      throw e;
    }
  };
  const body = async (c: Context) => {
    const t = await c.req.text().catch(() => "");
    try {
      return t ? JSON.parse(t) : {};
    } catch {
      return {};
    }
  };
  api.get(
    "/public/clinic/:slug",
    pub((c, slug) => {
      const cl = demo.clinic(slug);
      if (demo.hidden(slug)) throw new VoiceError(404, "not_found", "No clinic by that name.");
      c.header("referrer-policy", "no-referrer");
      const inv = c.req.query("i");
      if (needsInvite(c, cl) && !o.invites!.valid(slug, inv) && !letterOk(c.req.query("c"))) return c.html(invitePage(cl, { bad: !!inv }), inv ? 403 : 200);
      demo.scan(slug, c.req.query("c"), clientAddress(peerOf(c), (h) => c.req.header(h)));
      demo.warm(slug);
      return c.html(clinicPage(cl));
    }),
  );
  // the two-sided demo: the patient's call screen in the clinic's look, then boss mode, on one private link
  api.get(
    "/public/clinic/:slug/demo",
    pub((c, slug) => {
      const cl = demo.clinic(slug);
      if (!cl.boss || cl.lang !== "en" || !demo.validDemo(slug, c.req.query("k"))) throw new VoiceError(404, "not_found", "This link is not valid.");
      c.header("referrer-policy", "no-referrer");
      demo.warm(slug);
      demo.warm(slug, "boss");
      const lk = demo.look(slug);
      return c.html(twoSidedPage(cl, { logo: lk.logo, team: lk.team }, c.req.query("k") ?? ""));
    }),
  );
  // the clinic's activation page: the plan (14 days free, then 149 euros a month), one button to the hosted
  // checkout (POST …/checkout, the billing plug), and whether its receptionist is on.
  api.get(
    "/public/clinic/:slug/activar",
    pub((c, slug) => {
      const cl = demo.clinic(slug);
      c.header("referrer-policy", "no-referrer");
      return c.html(activationPage(cl, demo.plan(slug), { back: c.req.query("pago"), pay: clinicPayOrigin() }));
    }),
  );
  // the branded instant web call: a link the clinic sends; the page names who calls, one tap answers.
  api.get(
    "/public/clinic/:slug/llamada",
    pub((c, slug) => {
      const cl = demo.clinic(slug);
      if (demo.hidden(slug)) throw new VoiceError(404, "not_found", "No clinic by that name.");
      demo.scan(slug, c.req.query("c"), clientAddress(peerOf(c), (h) => c.req.header(h)));
      demo.warm(slug);
      c.header("referrer-policy", "no-referrer");
      return c.html(clinicPage(cl, { ring: true }));
    }),
  );
  // a trial clinic's magic link: its own receptionist, set up from its website, made the moment the link is
  // first opened (warm makes its ElevenLabs agent), its free days counted from that first open. The key is the credential.
  api.get(
    "/public/clinic/:slug/trial",
    pub(async (c, slug) => {
      const k = c.req.query("k") ?? "";
      const st = demo.openTrial(slug, k, { test: c.req.query("t") === "test", addr: clientAddress(peerOf(c), (h) => c.req.header(h)) });
      if (st.on) demo.warm(slug);
      c.header("referrer-policy", "no-referrer");
      // the page in the clinic's own look, with her first words to hear (made once, waited for at most 6 s)
      const fw = demo.firstWords(slug);
      const mp3 = await Promise.race([fw.mp3, new Promise<undefined>((ok) => (setTimeout(ok, 6000) as unknown as NodeJS.Timeout).unref?.())]);
      const first = { words: fw.words, mp3: mp3 ? `data:audio/mpeg;base64,${mp3.toString("base64")}` : undefined };
      return c.html(clinicPage(demo.clinic(slug), { trial: { ...st, look: demo.look(slug), first } }));
    }),
  );
  // the caller's own trace of one call: what was said, each promise with its day and its state.
  api.get(
    "/public/clinic/:slug/calls/:cid/trace",
    pub((c, slug) => {
      const t = demo.trace(slug, c.req.param("cid") ?? "", c.req.query("k") ?? "");
      c.header("referrer-policy", "no-referrer");
      return c.html(tracePage(t.clinic, t.call, t.tickets));
    }),
  );
  api.post(
    "/public/clinic/:slug/calls",
    pub(async (c, slug) => {
      const b = await body(c);
      const cl = demo.clinic(slug);
      let inv: string | undefined;
      const demoOk = demo.validDemo(slug, b.demo);
      if (needsInvite(c, cl) && !letterOk(b.code) && !demoOk) {
        const i = o.invites!.valid(slug, b.invite);
        const en = cl.lang === "en";
        if (!i) return c.json({ error: { code: "invite_needed", message: en ? "The demo works by invite. Ask for yours with your email." : "La demo funciona con invitación. Pida la suya con su correo." } }, 403);
        if (o.invites!.callsToday(i.token) >= INVITE_CALLS_PER_DAY) return c.json({ error: { code: "too_many", message: en ? "Your invite has made all of today's calls. Come back tomorrow." : "Su invitación ya ha hecho todas las llamadas de hoy. Vuelva mañana." } }, 429);
        inv = i.token;
      } else if (o.invites?.valid(slug, b.invite)) inv = String(b.invite).toLowerCase();
      const r = await demo.start(slug, clientAddress(peerOf(c), (h) => c.req.header(h)), b.code, b.mode === "boss" ? "boss" : "reception", typeof b.trial === "string" ? b.trial : "", { demo: demoOk ? b.demo : undefined });
      if (inv) o.invites!.mark(r.call, inv);
      return c.json(r, 201);
    }),
  );
  // the set-up call (clinicSetup.ts): the clinic's private page and its call start; the key is the credential.
  api.get(
    "/public/clinic/:slug/puesta-en-marcha",
    pub((c, slug) => {
      const k = c.req.query("k") ?? "";
      if (!demo.validSetup(slug, k)) throw new VoiceError(404, "not_found", "Este enlace de puesta en marcha no es válido.");
      demo.warm(slug, "setup");
      c.header("referrer-policy", "no-referrer");
      return c.html(clinicPage(demo.clinic(slug), { setup: k }));
    }),
  );
  api.post(
    "/public/clinic/:slug/setup/calls",
    pub(async (c, slug) => c.json(await demo.start(slug, clientAddress(peerOf(c), (h) => c.req.header(h)), undefined, "setup", c.req.query("k") ?? ""), 201)),
  );
  api.post(
    "/public/clinic/:slug/calls/:cid/tool",
    pub(async (c, slug) => {
      const p = toolIn.safeParse(await body(c));
      if (!p.success) return c.json({ error: { code: "validation_error", message: "name and args" } }, 400);
      return c.json(await demo.tool(slug, c.req.param("cid") ?? "", p.data.name, p.data.args ?? {}));
    }),
  );
  // her server tools: ElevenLabs itself posts each step, signed with the clinic's own key; no page needed
  api.post(
    "/public/clinic/:slug/hook/:tool",
    pub(async (c, slug) => {
      const b = await body(c);
      const name = c.req.param("tool") ?? "";
      if (!/^[a-z_]{2,40}$/.test(name) || !b || typeof b !== "object") return c.json({ error: { code: "validation_error", message: "tool and body" } }, 400);
      return c.json(await demo.hook(slug, c.req.header("x-clinic-hook") ?? "", name, b as Record<string, unknown>));
    }),
  );
  api.post(
    "/public/clinic/:slug/calls/:cid/conversation",
    pub(async (c, slug) => {
      const b = await body(c);
      return c.json(demo.bind(slug, c.req.param("cid") ?? "", String((b as { conversation?: unknown })?.conversation ?? "")));
    }),
  );
  api.post(
    "/public/clinic/:slug/calls/:cid/end",
    pub(async (c, slug) => {
      const p = endIn.safeParse(await body(c));
      if (!p.success) return c.json({ error: { code: "validation_error", message: "reason and transcript" } }, 400);
      return c.json(demo.end(slug, c.req.param("cid") ?? "", p.data));
    }),
  );
  // the owner's (signed in, not open): every demo call with its text and bookings.
  api.get("/clinic-demo/calls", (c) => c.json({ clinics: demo.list().map((x) => ({ slug: x.slug, clinic: x.clinic, sales: !!x.sales, lang: x.lang ?? "es", voice: demo.voiceOf(x) })), calls: demo.calls(Number(c.req.query("limit")) || 50) }));
  // the owner's (signed in): one clinic's EpicDesk Clinic chapters (Agent, Customers, Calls, Training) and its Monday
  // briefing, one page (clinicChapters.ts); the briefing alone as JSON for the home repo's briefing script.
  api.get("/clinic-demo/chapters/:slug", (c) => {
    c.header("referrer-policy", "no-referrer");
    return c.html(demo.chapters(c.req.param("slug") ?? ""));
  });
  // her proposals and Learnings (JSON), and the practice's decision on one proposal. The chapters page's
  // forms post here relative to it (learnings/<id>), so the same page decides on the owner's view and, through the
  // workspace route (clinicWorkspace.ts), inside the clinic's own workspace.
  api.get("/clinic-demo/learnings/:slug", (c) => c.json(demo.learnings(c.req.param("slug") ?? "")));
  // the learning track as data (feedback, event log, protocol checks, proof), and a person's feedback on a call
  api.get("/clinic-demo/learning-track/:slug", (c) => c.json(demo.learningTrack(c.req.param("slug") ?? "")));
  api.get("/clinic-demo/live-prompt/:slug", async (c) => {
    try {
      return c.json(await demo.livePrompt(c.req.param("slug") ?? ""));
    } catch (e) {
      if (e instanceof VoiceError) return c.json({ error: { code: e.code, message: e.message } }, e.status as 400);
      throw e;
    }
  });
  api.post("/clinic-demo/chapters/feedback/:call", async (c) => {
    const form = !/json/.test(c.req.header("content-type") ?? "");
    const b = (form ? await c.req.parseBody().catch(() => ({})) : await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    try {
      const f = demo.feedback(c.req.param("call") ?? "", {
        text: String(b.text ?? ""),
        ...(typeof b.by === "string" ? { by: b.by } : {}),
        voice: b.voice === true || b.voice === "1",
        ...(typeof b.slug === "string" && b.slug ? { slug: b.slug } : {}),
      });
      return form ? c.redirect(`/api/clinic-demo/chapters/${encodeURIComponent(f.slug)}#inbox`, 303) : c.json(f);
    } catch (e) {
      if (e instanceof VoiceError) return c.json({ error: { code: e.code, message: e.message } }, e.status as 400);
      throw e;
    }
  });
  api.post("/clinic-demo/chapters/learnings/:id", async (c) => {
    const form = !/json/.test(c.req.header("content-type") ?? "");
    const b = (form ? await c.req.parseBody().catch(() => ({})) : await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    try {
      const p = await demo.decideLearning(c.req.param("id") ?? "", {
        action: String(b.action ?? ""),
        ...(typeof b.text === "string" ? { text: b.text } : {}),
        ...(typeof b.by === "string" ? { by: b.by } : {}),
        ...(typeof b.slug === "string" && b.slug ? { slug: b.slug } : {}),
      });
      return form ? c.redirect(`/api/clinic-demo/chapters/${encodeURIComponent(p.slug)}#inbox`, 303) : c.json(p);
    } catch (e) {
      if (e instanceof LearnError) return c.json({ error: { code: e.code, message: e.message } }, e.status);
      throw e;
    }
  });
  api.get("/clinic-demo/caps", (c) => c.json({ month: new Date().toISOString().slice(0, 7), callMaxMinutes: CLINIC_CALL_MAX_S / 60, defaultCapMinutes: CLINIC_MONTH_MINUTES, clinics: demo.caps() }));
  api.get("/clinic-demo/briefing/:slug", (c) => c.json(demo.briefing(c.req.param("slug") ?? "")));
  // the owner's (signed in): each clinic's private set-up link and the objectives its file holds.
  // and the links the owner hands a clinic, on its public address (<public>/clinics/<slug>/…), never the private console's.
  // the owner's (signed in): each trial clinic's magic link, on its public address, and when it was first opened.
  api.get("/clinic-demo/trials", (c) =>
    c.json({
      trials: demo
        .list()
        .filter((x) => !!x.trial)
        .map((x) => ({ slug: x.slug, clinic: x.clinic, from: x.trial!.from, link: demo.trialLink(x.slug), publicTrial: publicTrial(x.slug, demo.trialLink(x.slug)), ...demo.trial(x.slug), counts: demo.trialCounts(x.slug) })),
    }),
  );
  // the owner's (signed in): reset trials to zero before the real send, {slugs: [...]}.
  api.post("/clinic-demo/trials/reset", async (c) => {
    const b = (await body(c)) as { slugs?: unknown };
    const slugs = Array.isArray(b.slugs) ? b.slugs.filter((x): x is string => typeof x === "string") : [];
    if (!slugs.length) return c.json({ error: { code: "validation_error", message: "slugs: the trial clinics to reset" } }, 400);
    return c.json({ reset: slugs.map((s) => demo.resetTrial(s)) });
  });
  // the owner's (signed in): each two-sided demo's private link, on its public address.
  api.get("/clinic-demo/two-sided", (c) =>
    c.json({
      demos: demo
        .list()
        .filter((x) => !!x.boss)
        .map((x) => ({ slug: x.slug, clinic: x.clinic, madeUp: !!x.madeUp, link: demo.demoLink(x.slug), publicLink: publicDemo(x.slug, demo.demoLink(x.slug)) })),
    }),
  );
  api.get("/clinic-demo/setup", (c) =>
    c.json({ clinics: demo.list().map((x) => ({ slug: x.slug, clinic: x.clinic, link: demo.setupLink(x.slug), ...publicLinks(x.slug, demo.setupLink(x.slug)), objectives: x.objectives ?? [], objectivesFromCall: x.objectivesFromCall ?? null })) }),
  );
}

// ---------- the page ----------

export const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
// the ElevenLabs browser client, pinned (the console's web app uses the same version): clinicDirect.ts voiceLib.

export interface TrialView {
  openedAt: string | null;
  endsAt: string | null;
  days: number;
  on: boolean;
  /** the clinic's own look (data addresses) and her first words, with their sound when ElevenLabs made it. */
  look?: TrialLook;
  first?: { words: string; mp3?: string };
}
export interface TrialLook {
  shot?: string;
  logo?: string;
  /** its team picture (the two-sided demo's call screen). */
  team?: string;
}
export function clinicPage(c: Clinic, o: { ring?: boolean; letter?: { code: string; clinic: string }; setup?: string; trial?: TrialView } = {}): string {
  if (o.setup) return setupPage(c, o.setup);
  if (c.ours && c.sales && !o.letter && !o.trial) return oursPage(c);
  if ((c.lang === "en" || o.trial) && !o.letter) return clinicPageEn(c, o);
  const s = c.sales;
  // a Catalan clinic (set up from the Catalan call, clinicIntake.ts) gets its page in Catalan
  const ca = c.lang === "ca" && !s && !o.letter;
  const caller = c.receptionist ?? (ca ? "Recepció" : "Recepción");
  const days = WEEKDAYS.slice(1).concat(WEEKDAYS[0]).filter((d) => (c.hours[d] ?? []).length);
  const dayName = (d: string) => (ca ? DAYS_CA_OF[d] : `${d[0].toUpperCase()}${d.slice(1)}`);
  const title = s ? `Pruebe la recepcionista por voz · ${s.company}` : ca ? `${c.clinic} · Truqui a recepció` : `${c.clinic} · Llame a recepción`;
  const punch = s
    ? `Llame a nuestra recepcionista por voz: contesta, informa y reserva cita en español, a cualquier hora. Pregúntele también cuánto cuesta para su clínica.`
    : ca
      ? `Truqui a la recepció de ${c.clinic}: l'informa i li reserva hora, a qualsevol hora, en català.`
      : `Llame a la recepción de ${c.clinic}: le informa y le reserva cita, a cualquier hora.`;
  const flow = ca
    ? ["Algú truca", `${c.receptionist ?? "La recepcionista"} contesta`, "Busca hora lliure", "Hora reservada"]
    : ["Alguien llama", `${c.receptionist ?? "La recepcionista"} contesta`, "Busca hora libre", "Cita reservada"];
  return `<!doctype html>
<html lang="${ca ? "ca" : "es"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>
${clinicFonts(PAGE_CSS)}</style></head><body><main>
${
  o.letter
    ? `<span class="tag">Su carta · código ${esc(o.letter.code)}</span>
<h1 data-testid="letter-clinic">${esc(o.letter.clinic)}: hable ahora con nuestra recepcionista de IA</h1>
<p class="punch">Es un agente de inteligencia artificial y esto es una demostración en directo. Pregúntele lo que quiera, como lo haría un paciente o usted mismo.</p>
<div class="flow" aria-hidden="true">${["Pulse el botón", "Hable con ella", "Pregunte el precio"].map((f) => `<span>${esc(f)}</span>`).join("<i>→</i>")}</div>`
    : o.ring
    ? `<span class="tag">Llamada entrante</span>
<h1 id="who">${esc(caller)} de ${esc(c.clinic)} le llama</h1>
<p class="punch">Pulse Contestar y hable. Sin descargar nada y sin WhatsApp. Al colgar, la llamada y lo que quede pendiente quedan en una página solo suya.</p>
<div class="flow" aria-hidden="true">${["Contestar", "Hablar", "Su página con lo pendiente"].map((f) => `<span>${esc(f)}</span>`).join("<i>→</i>")}</div>`
    : `<span class="tag">${s ? `Demo · ${esc(s.company)}` : esc(c.city)}</span>
<h1>${esc(c.clinic)}</h1>
<p class="punch">${esc(punch)}</p>
<div class="flow" aria-hidden="true">${flow.map((f) => `<span>${esc(f)}</span>`).join("<i>→</i>")}</div>`
}
<button id="call" data-testid="call-start" disabled>${o.ring ? (ca ? "Contestar" : "Contestar") : o.letter ? "Empezar la llamada" : ca ? "Trucar a recepció" : "Llamar a recepción"}</button>
<button id="hang" data-testid="call-hangup">${ca ? "Penjar" : "Colgar"}</button>
<p id="status" role="status">${ca ? "Preparant la línia…" : "Preparando la línea…"}</p>
<ul id="lines" aria-live="polite"></ul>
<p id="trace" class="small" hidden><a data-testid="call-trace" href="#">Su llamada y lo que queda pendiente</a>: esta página es solo suya, guárdela.</p>
${
  s
    ? `<section id="offer"><h2>Lo que recibe su clínica</h2>
<p>${esc(s.what)}</p>
<p class="price">${esc(s.price.replace(/,.*$/, ""))}</p>
<table>
<tr><td>Teléfono y WhatsApp, todas las llamadas</td><td>${esc(s.price.replace(/,.*$/, ""))}</td></tr>
${s.priceWhatsappOnly ? `<tr><td>Solo WhatsApp</td><td>${esc(s.priceWhatsappOnly.replace(/,.*$/, ""))}</td></tr>` : ""}
<tr><td>Prueba en su propio número</td><td>${s.trialDays} días gratis</td></tr>
<tr><td>Puesta en marcha</td><td>una llamada de 45 minutos</td></tr>
</table>
<p class="small">${esc(s.terms ?? "")} Pídale a la recepcionista que le llame el equipo.</p></section>`
    : ""
}
<section id="clinic"><h2>La clínica</h2>
<table>${days.map((d) => `<tr><td>${dayName(d)}</td><td>${c.hours[d].map((r) => r.replace("-", "–")).join(", ")}</td></tr>`).join("")}</table>
<table style="margin-top:12px">${c.services.map((x) => `<tr><td>${esc(x.name)}</td><td>${esc(x.price)}</td></tr>`).join("")}</table>
</section>
<p class="small" style="margin-top:24px">${
  ca
    ? "Cal micròfon. No guardem l'àudio, només el text de la trucada. La recepcionista no truca mai ningú: només contesta."
    : `${c.madeUp ? "Clínica de demostración: pacientes, citas y precios inventados. " : ""}Necesita micrófono. No guardamos el audio, solo el texto de la llamada. La recepcionista nunca llama a nadie: solo contesta.`
}</p>${
  o.letter
    ? `
<p class="small" id="privacy">Privacidad: ${esc(s?.company ?? "Nuestro equipo")} tomó la dirección postal de su clínica de su web pública y solo la usa para esta carta. Esta página cuenta cuántas veces se abre su código, sin cookies.${s?.contact ? ` Para que borremos sus datos o no volver a recibir nada, escriba a ${esc(s.contact)}.` : ""}</p>`
    : ""
}
</main>
${callScript(c.slug, "/calls", [...findCustomerTool(c).map((t) => t.name), "free_slots", "book_appointment", "move_appointment", "send_invite", "book_follow_up", "file_ticket", LEARN_TOOL, "qualify_lead"], ca ? caller : "Recepción", o.letter?.code ?? "", ca ? { ui: CALL_UI_CA } : {})}</body></html>`;
}

export const PAGE_CSS = `@font-face{font-family:"Inter";font-weight:400;font-display:swap;src:url(/fonts/inter-400.woff2) format("woff2")}
@font-face{font-family:"Inter";font-weight:600;font-display:swap;src:url(/fonts/inter-600.woff2) format("woff2")}
:root{--paper:#f6f3ec;--ink:#1d1b17;--muted:#6b665c;--line:#d9d3c5;--green:#1f5c45;--card:#fffdf8}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.5 Inter,system-ui,sans-serif}
main{max-width:640px;margin:0 auto;padding:28px 16px 48px}
.tag{display:inline-block;font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);border:1px solid var(--line);border-radius:999px;padding:2px 10px}
h1{font-size:26px;line-height:1.2;margin:12px 0 8px;font-weight:600}
.punch{font-size:18px;margin:0 0 20px}
.flow{display:flex;align-items:center;gap:6px;margin:0 0 24px;flex-wrap:wrap}
.flow span{border:1px solid var(--ink);border-radius:8px;padding:6px 10px;font-size:14px;background:var(--card)}
.flow i{font-style:normal;color:var(--muted)}
.flow span:last-child{border-color:var(--green);color:var(--green);font-weight:600}
#call{display:block;width:100%;padding:18px;border:0;border-radius:12px;background:var(--green);color:#fff;font:600 19px Inter,system-ui,sans-serif;cursor:pointer}
#call[disabled]{opacity:.6;cursor:default}
#hang{display:none;width:100%;margin-top:10px;padding:14px;border:1px solid var(--ink);border-radius:12px;background:transparent;font:600 16px Inter,system-ui,sans-serif;cursor:pointer;color:var(--ink)}
#status{min-height:24px;margin:12px 0 0;color:var(--muted);font-size:15px}
#lines{margin:16px 0 0;padding:0;list-style:none}
#lines li{margin:0 0 8px;padding:8px 12px;border-radius:10px;background:var(--card);border:1px solid var(--line);font-size:15px}
#lines li.voice{border-color:var(--green)}
#lines li b{font-weight:600;margin-right:6px}
section{margin-top:28px;border-top:1px solid var(--line);padding-top:16px}
h2{font-size:17px;margin:0 0 10px;font-weight:600}
table{width:100%;border-collapse:collapse;font-size:15px}
td{padding:6px 0;border-bottom:1px solid var(--line);vertical-align:top}
td:last-child{text-align:right;white-space:nowrap;padding-left:12px}
.price{font-size:22px;font-weight:600;color:var(--green)}
.small{font-size:13px;color:var(--muted)}
`;

/** the questions a caller to an Irish dental practice is likely to ask (the owner, 28 Nov, vn_d168d96e: "we should just be
 * able to, like, have an idea for what are the questions that are likely to be asked"); each one is a button that asks it
 * on the call. */
export const LIKELY_QUESTIONS_EN: { topic: string; ask: string }[] = [
  { topic: "Opening hours", ask: "Hi, what time are you open until today?" },
  { topic: "A new booking", ask: "I'd like to book a check-up for next week, please." },
  { topic: "Changing an appointment", ask: "I need to move my appointment on Thursday. Can you help?" },
  { topic: "Prices", ask: "How much is a scale and polish?" },
  { topic: "PRSI and insurance", ask: "Can I use my PRSI for a check-up, and do you take VHI?" },
  { topic: "Medical card", ask: "Do you see medical card patients?" },
  { topic: "Where you are", ask: "Where are you, and is there parking nearby?" },
  { topic: "A toothache today", ask: "I've a bad toothache. Can someone see me today?" },
  { topic: "A person, please", ask: "Can I speak to someone about getting implants?" },
  { topic: "For your clinic", ask: "I run a dental practice. How would this work for us, and what does it cost?" },
];
export const CALL_UI_EN = {
  you: "You",
  failed: "Could not: ",
  again: "Call again",
  endedBye: "Call ended. Thank you.",
  ended: "Call ended.",
  ready: "Press the button and speak normally, or tap a question below.",
  noLoad: "The call could not load. Reload the page.",
  connecting: "Connecting…",
  live: "Live. Speak whenever you like, or tap a question.",
  error: "Error: ",
  mic: "The call needs your microphone.",
  noLine: "The line did not come up. Press the button to try again.",
};

/** an English clinic's call page (the Irish demo, /clinics/demo?i=…): one button, and the questions callers are likely to
 * ask, each one tap; in the product's brand of the landing page, online only (a call from the browser, no number). */
function clinicPageEn(c: Clinic, o: { ring?: boolean; trial?: TrialView } = {}): string {
  if (o.trial) return trialPage(c, o.trial);
  const s = c.sales;
  const who = c.receptionist ?? "Reception";
  const days = WEEKDAYS.slice(1).concat(WEEKDAYS[0]).filter((d) => (c.hours[d] ?? []).length);
  const title = s ? `Hear ${who} answer · ${s.company}` : `${c.clinic} · Call reception`;
  const euro = s?.price.match(/(\d+)\s*euro/i)?.[1];
  const css = `
.call{margin-top:40px;max-width:30rem}
#call,#hang{width:100%;min-height:56px;font-size:1.0625rem}
#hang{display:none;margin-top:8px}
#status{min-height:1.5em;margin-top:12px;color:var(--muted);font-size:.9375rem}
#lines{list-style:none;padding:0;margin:24px 0 0}
#lines li{padding-block:12px;border-top:1px solid var(--rule);font-family:var(--serif);font-size:1.125rem;line-height:1.4}
#lines li:last-child{border-bottom:1px solid var(--rule)}
#lines li b{display:block;font-family:var(--sans);font-size:.8125rem;font-weight:600;color:var(--muted);margin-bottom:2px}
#lines li.voice b{color:var(--ink-2)}
#trace{margin-top:16px}
.qs h2{font-family:var(--sans);font-size:1.25rem;font-weight:600;letter-spacing:0;max-width:none}
.qs .small{margin-top:6px}
.asks{list-style:none;padding:0;margin:20px 0 0;border-bottom:1px solid var(--rule)}
.asks button{display:grid;grid-template-columns:minmax(0,9.5rem) minmax(0,1fr);gap:16px;width:100%;text-align:left;padding:14px 0;border:0;border-top:1px solid var(--rule);background:transparent;color:var(--ink);cursor:pointer}
.asks button:hover .q{color:var(--ink-2);text-decoration:underline;text-decoration-color:var(--rule);text-underline-offset:.2em}
.asks .t{font-size:.875rem;font-weight:600;color:var(--muted);padding-top:2px}
.asks .q{font-family:var(--serif);font-size:1.125rem;line-height:1.35}
.price-in{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:64px;align-items:center}
.figure{background:var(--paper-3);border-radius:var(--radius);padding:56px 40px}
.amount{font-family:var(--serif);font-variant-numeric:tabular-nums;font-size:clamp(4rem,8vw,7rem);line-height:.95;letter-spacing:-0.03em}
.per{margin-top:12px;font-size:1.25rem}
.trial{margin-top:20px;color:var(--ink-2);font-weight:600}
.practice{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:64px;margin-top:40px}
@media (max-width:60rem){.price-in,.practice{grid-template-columns:minmax(0,1fr);gap:40px}}
@media (max-width:40rem){.asks button{grid-template-columns:minmax(0,1fr);gap:2px}.figure{padding:40px 24px}}
`;
  return `<!doctype html>
<html lang="en-IE"><head>${brandHead(title, css)}</head><body>
${brandNav(s?.company ?? c.clinic)}
<main>
<section class="hero" aria-labelledby="h"><div class="container split">
<div>
<h1 id="h">${s ? `Call ${esc(c.clinic)} and hear ${esc(who)} answer.` : esc(c.clinic)}</h1>
<p class="lead">${s ? `${esc(who)} is the AI receptionist of this made-up ${esc(c.city)} practice. Ask what your patients ask, the way they ask it.` : `Call reception: ${esc(who)} answers, books and passes on what needs a person.`}</p>
<div class="call">
<button id="call" class="btn" data-testid="call-start" disabled>${o.ring ? "Answer" : `Call ${esc(who)}`}</button>
<button id="hang" class="btn btn-quiet" data-testid="call-hangup">Hang up</button>
<p id="status" role="status">Getting the line ready…</p>
<ul id="lines" aria-live="polite"></ul>
<p id="trace" class="small" hidden><a data-testid="call-trace" href="#">Your call and what is still to do</a>: this page is yours alone, keep it.</p>
</div>
</div>
<section id="questions" class="qs" data-testid="likely-questions" aria-labelledby="qh">
<h2 id="qh">What callers to an Irish practice ask</h2>
<p class="small">Tap one to ask it on the call, or say it in your own words.</p>
<ul class="asks">${LIKELY_QUESTIONS_EN.map((q) => `<li><button type="button" data-ask="${esc(q.ask)}"><span class="t">${esc(q.topic)}</span><span class="q">${esc(q.ask)}</span></button></li>`).join("")}</ul>
</section>
</div></section>
${
  s
    ? `<section id="offer" class="band mist" aria-labelledby="oh"><div class="container price-in">
${euro ? `<div class="figure"><p class="amount">€${esc(euro)}</p><p class="per">a month per clinic</p><p class="trial">The first ${s.trialDays} days are free.</p></div>` : ""}
<div><h2 id="oh">What your clinic gets.</h2>
<ul class="rows">
<li><span>Setting up</span><span>One 45 minute call with us</span></li>
<li><span>How it answers</span><span>Online, in a call from your browser</span></li>
<li><span>Free trial</span><span>${s.trialDays} days, from your own link</span></li>
<li><span>Leaving</span><span>Cancel any month</span></li>
</ul>
<p class="small" style="margin-top:16px">Ask ${esc(who)} on the call and our team gets back to you.</p></div>
</div></section>`
    : ""
}
<section id="clinic" class="band" aria-labelledby="ch"><div class="container">
<h2 id="ch">The practice${c.madeUp ? ", made up for the demo" : ""}.</h2>
<div class="practice">
<div><h3>Opening hours</h3><ul class="rows">${days.map((d) => `<li><span>${dayEn(d)}</span><span>${c.hours[d].map((r) => r.replace("-", "–")).join(", ")}</span></li>`).join("")}</ul></div>
<div><h3>Prices</h3><ul class="rows">${c.services.map((x) => `<li><span>${esc(x.name)}</span><span>${esc(x.price)}</span></li>`).join("")}</ul></div>
</div>
</div></section>
</main>
${brandFoot({ company: s?.company, contact: s?.contact, legal: s?.legal, note: `${c.madeUp ? "Demo practice: patients, appointments and prices are made up. " : ""}You need a microphone. We keep the text of the call, never the audio. ${who} never rings anyone: it only answers.` })}
${callScript(c.slug, "/calls", [...findCustomerTool(c).map((t) => t.name), "free_slots", "book_appointment", "move_appointment", "send_invite", "book_follow_up", "file_ticket", LEARN_TOOL, "qualify_lead"], who, "", { ui: CALL_UI_EN })}</body></html>`;
}

const dayMonth = (iso: string) => {
  const d = new Date(iso);
  return `${d.getUTCDate()} ${EN_MONTHS[d.getUTCMonth()][0].toUpperCase()}${EN_MONTHS[d.getUTCMonth()].slice(1)}`;
};
const hostOf = (u: string) => {
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch {
    return u;
  }
};

/** a trial clinic's own page, opened by its magic link: its receptionist made from its website, one call button,
 * what she learned from the site, and EpicDesk Clinic's price to keep her. In the clinic page's brand, online only. */
function trialPage(c: Clinic, t: TrialView): string {
  const s = c.sales;
  const who = c.receptionist ?? "Reception";
  const days = WEEKDAYS.slice(1).concat(WEEKDAYS[0]).filter((d) => (c.hours[d] ?? []).length);
  const site = c.trial?.from ?? "";
  const euro = s?.price.match(/(\d+)\s*euro/i)?.[1];
  const css = `
.call{margin-top:40px;max-width:30rem}
#call,#hang{width:100%;min-height:56px;font-size:1.0625rem}
#hang{display:none;margin-top:8px}
#status{min-height:1.5em;margin-top:12px;color:var(--muted);font-size:.9375rem}
#lines{list-style:none;padding:0;margin:24px 0 0}
#lines li{padding-block:12px;border-top:1px solid var(--rule);font-family:var(--serif);font-size:1.125rem;line-height:1.4}
#lines li:last-child{border-bottom:1px solid var(--rule)}
#lines li b{display:block;font-family:var(--sans);font-size:.8125rem;font-weight:600;color:var(--muted);margin-bottom:2px}
#lines li.voice b{color:var(--ink-2)}
#trace{margin-top:16px}
.days{margin-top:16px;font-weight:600;color:var(--ink-2)}
.qs h2{font-family:var(--sans);font-size:1.25rem;font-weight:600;letter-spacing:0;max-width:none}
.qs .small{margin-top:6px}
.asks{list-style:none;padding:0;margin:20px 0 0;border-bottom:1px solid var(--rule)}
.asks button{display:grid;grid-template-columns:minmax(0,9.5rem) minmax(0,1fr);gap:16px;width:100%;text-align:left;padding:14px 0;border:0;border-top:1px solid var(--rule);background:transparent;color:var(--ink);cursor:pointer}
.asks button:hover .q{color:var(--ink-2);text-decoration:underline;text-decoration-color:var(--rule);text-underline-offset:.2em}
.asks .t{font-size:.875rem;font-weight:600;color:var(--muted);padding-top:2px}
.asks .q{font-family:var(--serif);font-size:1.125rem;line-height:1.35}
.price-in{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:64px;align-items:center}
.figure{background:var(--paper-3);border-radius:var(--radius);padding:56px 40px}
.amount{font-family:var(--serif);font-variant-numeric:tabular-nums;font-size:clamp(4rem,8vw,7rem);line-height:.95;letter-spacing:-0.03em}
.per{margin-top:12px;font-size:1.25rem}
.practice{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:64px;margin-top:40px}
.rows li span:last-child{overflow-wrap:anywhere}
@media (max-width:60rem){.price-in,.practice{grid-template-columns:minmax(0,1fr);gap:40px}}
@media (max-width:40rem){.asks button{grid-template-columns:minmax(0,1fr);gap:2px}.figure{padding:40px 24px}}

.cbar{background:var(--brand);color:#fff;padding-block:14px}
.cbar .container{display:flex;align-items:center;gap:16px;flex-wrap:wrap}
.cbar img{height:28px;width:auto}
.cbar span{font-size:.9375rem;opacity:.9}
.callapp{margin-top:32px;max-width:32rem;border-radius:14px;overflow:hidden;background:#13282B;color:#FAFAF7}
.ctop{display:flex;align-items:center;gap:12px;background:var(--brand);color:#fff;padding:12px 16px}
.ctop img{height:26px;width:auto;max-width:40%}
.ctop .mono{display:grid;place-items:center;width:32px;height:32px;border-radius:8px;background:rgba(255,255,255,.16);font-weight:700}
.ctop .t{display:flex;flex-direction:column;line-height:1.2;min-width:0}
.ctop .t b{font-size:.9375rem}
.ctop .t span{font-size:.8125rem;opacity:.8}
.clock{margin-left:auto;font-variant-numeric:tabular-nums;font-size:.875rem;opacity:.85}
.stage{display:flex;flex-direction:column;align-items:center;text-align:center;padding:28px 20px 8px}
.ava{--lv:0;display:grid;place-items:center;width:96px;height:96px;border-radius:50%;background:var(--brand);border:2px solid rgba(255,255,255,.18);font-family:var(--serif);font-size:2.5rem;color:#fff;box-shadow:0 0 0 calc(var(--lv) * 16px) rgba(156,195,180,.28);transition:box-shadow 80ms linear}
.who{margin-top:14px;font-family:var(--serif);font-size:1.625rem;line-height:1.15}
.role{margin-top:4px;font-size:.875rem;color:rgba(250,250,247,.72);max-width:26ch}
.wave{display:flex;align-items:center;justify-content:center;gap:3px;height:44px;width:100%;max-width:18rem;margin-top:18px}
.wave i{display:block;flex:1 1 0;max-width:4px;min-height:3px;height:8%;border-radius:2px;background:#9CC3B4;transition:height 70ms linear}
.wave.mine{height:24px;margin:0;max-width:none}
.wave.mine i{background:rgba(250,250,247,.62)}
.callapp #status{margin-top:12px;color:rgba(250,250,247,.72);font-size:.875rem;min-height:1.4em}
.you{display:flex;align-items:center;gap:12px;margin:12px 16px 0;padding:10px 12px;border-radius:10px;background:rgba(255,255,255,.06)}
.you span{font-size:.8125rem;font-weight:600;color:rgba(250,250,247,.72);flex:none}
.callapp .two{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:8px;margin:12px 16px 0}
.callapp .two .p{display:flex;align-items:center;gap:10px;border:1px solid rgba(255,255,255,.14);border-radius:10px;padding:8px 10px;min-width:0}
.callapp .two .p.on{border-color:#9CC3B4;background:rgba(156,195,180,.12)}
.callapp .two .p i{flex:none;display:grid;place-items:center;width:30px;height:30px;border-radius:50%;background:rgba(255,255,255,.12);font-style:normal;font-weight:700;font-size:.875rem}
.callapp .two .p.on i{background:#9CC3B4;color:#13282B}
.callapp .two .p b{display:block;font-size:.9375rem;line-height:1.2}
.callapp .two .p span span{display:block;font-size:.75rem;color:rgba(250,250,247,.66);line-height:1.25}
.ctrl{padding:16px}
.callapp #call{background:#9CC3B4;color:#13282B;border-radius:999px}
.callapp #call:hover{background:#B5D3C7}
.callapp #hang{margin-top:0;background:#B42318;color:#fff;border:0;border-radius:999px}
.callapp #hang:hover{background:#912018}
.callapp #torep{margin-top:8px;width:100%;color:#FAFAF7;border-color:rgba(250,250,247,.5);border-radius:999px}
.callapp #torep:hover{background:rgba(255,255,255,.08)}
#torep[hidden]{display:none}
.callapp #lines{max-height:16rem;overflow-y:auto;overscroll-behavior:contain;margin:0 16px;padding-right:8px}
.callapp #lines:empty{display:none}
.callapp #lines li{border-color:rgba(255,255,255,.12);color:#FAFAF7;font-size:1.0625rem}
.callapp #lines li b,.callapp #lines li.voice b{color:#9CC3B4}
.callapp #trace{margin:12px 16px 0;color:rgba(250,250,247,.72)}
.callapp .chan{margin:16px 0 0;padding:14px 16px;border-top:1px solid rgba(255,255,255,.1);font-size:.8125rem;color:rgba(250,250,247,.66)}

.look{padding-block:40px 48px;border-bottom:1px solid var(--rule);background:#fff;font-family:var(--cf-b)}
.look-in{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.15fr);gap:56px;align-items:center}
.clogo{display:block;max-height:56px;max-width:min(100%,18rem);width:auto;margin-bottom:24px}
.cname{font-family:var(--cf-h);font-size:1.5rem;font-weight:700;color:var(--cc);margin:0 0 20px}
.look h1{font-family:var(--cf-h);font-size:clamp(2rem,4.2vw,3rem);line-height:1.08;letter-spacing:-0.01em;max-width:16ch}
.look .lead{margin-top:14px;font-size:1.1875rem;max-width:34ch}
.callnow{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;width:100%;max-width:28rem;min-height:84px;margin-top:28px;padding:14px 24px;border:0;border-radius:16px;background:color-mix(in srgb,var(--cc) 86%,#000);color:#fff;cursor:pointer;font-family:var(--cf-h)}
.callnow b{font-size:1.5rem;line-height:1.1}
.callnow span{font-size:.9375rem;opacity:.9;font-family:var(--cf-b)}
.callnow:hover{background:color-mix(in srgb,var(--cc) 72%,#000)}
.callnow:disabled{opacity:.5;cursor:default}
.first{margin-top:24px;max-width:28rem;padding:16px 18px;border-left:3px solid var(--cc);background:color-mix(in srgb,var(--cc) 7%,#fff);border-radius:0 12px 12px 0}
.hear{display:inline-flex;align-items:center;gap:10px;padding:0;border:0;background:transparent;color:var(--ink);font:600 1rem var(--sans);cursor:pointer}
.hear i{display:grid;place-items:center;width:36px;height:36px;border-radius:50%;background:var(--cc);color:#fff}
.hear i svg{width:14px;height:14px}
.hear.on i{background:var(--ink)}
.fw{margin:10px 0 0;font-family:var(--serif);font-size:1.0625rem;line-height:1.45;color:var(--ink-2)}
.site{margin:0;border:1px solid var(--rule);border-radius:12px;overflow:hidden;background:#fff}
.site .bar{display:flex;align-items:center;gap:6px;padding:8px 12px;background:var(--paper-3);border-bottom:1px solid var(--rule)}
.site .bar i{width:9px;height:9px;border-radius:50%;background:var(--rule)}
.site .bar span{margin-left:8px;flex:1;min-width:0;padding:3px 10px;border-radius:999px;background:#fff;font-size:.8125rem;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.site .view{position:relative;aspect-ratio:8/5;background:#fff}
.site .view img{display:block;width:100%;height:100%;object-fit:cover;object-position:top}
.widget{position:absolute;right:14px;bottom:14px;display:flex;align-items:center;gap:10px;padding:10px 16px 10px 12px;border-radius:999px;background:color-mix(in srgb,var(--cc) 86%,#000);color:#fff;font:600 .9375rem/1.15 var(--cf-b);box-shadow:0 6px 18px rgba(0,0,0,.25)}
.widget small{display:block;font-weight:400;font-size:.75rem;opacity:.85}
.widget .dot{width:10px;height:10px;border-radius:50%;background:#7CE0A3;flex:none}
.site figcaption{padding:10px 14px;font-size:.8125rem;color:var(--muted);border-top:1px solid var(--rule)}
@media (max-width:60rem){.look-in{grid-template-columns:minmax(0,1fr);gap:32px}.look{padding-block:28px 36px}}
@media (max-width:40rem){.widget{right:8px;bottom:8px;padding:7px 12px 7px 9px;font-size:.8125rem}.widget small{display:none}}
`;
  const asks = [
    { topic: "Booking", ask: "Hi, I'd like to book a check-up. What have you got next week?" },
    { topic: "Hours", ask: "What time are you open until on Friday?" },
    { topic: "Price", ask: "How much is a scale and polish?" },
    { topic: "Pain", ask: "I've a toothache since last night. Can someone see me today?" },
    { topic: "The practice", ask: "I'm from the practice. Here is what would help us most." },
  ];
  const rep = c.rep && s ? c.rep.name : "";
  // his note e-f575d2: "It should be clear that this is a representative of their team."
  const recRole = `AI receptionist, on behalf of the ${c.clinic} team`;
  const repRole = `Sales rep, on behalf of the ${s?.company ?? "EpicDesk"} team`;
  const brandCss = c.brand ? `:root{--brand:${c.brand.color}}` : `:root{--brand:var(--ink-2)}`;
  const daysLine = t.on && t.endsAt ? `Your free trial: ${t.days} days, until ${dayMonth(t.endsAt)}. No card, nothing to install.` : "The free days of this trial are over. Keep her with EpicDesk Clinic below.";
  // (his note e-52fa61): the page loads in the clinic's own look inside our frame, a big "call her now" button,
  // and her first words to hear
  const look = t.look ?? {};
  const bf = c.brand?.font;
  const fams = [bf?.heading, bf?.body].filter((f, i, a): f is string => !!f && !!GOOGLE_FONTS[f] && a.indexOf(f) === i);
  // the clinic's own fonts from our clinic address (copies in the clinic site's fonts folder), never Google's.
  const gLink = fams.length
    ? `<style>${fams.flatMap((f) => GOOGLE_FONTS[f]!.map(([file, weight]) => `@font-face{font-family:"${f}";font-weight:${weight};font-display:swap;src:url(${clinicAsset(`/clinics/fonts/${file}`)}) format("woff2")}`)).join("\n")}</style>`
    : "";
  const q = (f?: string) => (f ? `"${f.replace(/["\\<>;{}]/g, "")}",` : "");
  const lookCss = `:root{--cc:${c.brand?.color ?? "var(--ink-2)"};--cf-h:${q(bf?.heading)}var(--serif);--cf-b:${q(bf?.body)}var(--sans)}`;
  const siteHost = hostOf(c.brand?.from ?? site);
  const play = `<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M3 1.5v11l9-5.5z" fill="currentColor"/></svg>`;
  const lookHtml = `<section class="look" data-testid="clinic-look" aria-labelledby="h"><div class="container look-in">
<div>
${look.logo ? `<img class="clogo" src="${esc(look.logo)}" alt="${esc(c.clinic)}" data-testid="clinic-logo">` : `<p class="cname" data-testid="clinic-logo">${esc(c.clinic)}</p>`}
<h1 id="h" data-testid="trial-clinic">${esc(who)}, ${esc(c.clinic)}'s own receptionist.</h1>
<p class="lead">We already built her for you. She already knows your hours, your prices and your team.</p>
<button class="callnow" id="callnow" type="button" data-testid="call-now"${t.on ? "" : " disabled"}><b>Call ${esc(who)} now</b><span>She already knows ${esc(c.clinic)}</span></button>
${
  t.first
    ? `<div class="first" data-testid="first-words">${t.first.mp3 ? `<button class="hear" id="hear" type="button" data-testid="hear-first"><i>${play}</i>Hear her first words</button><audio id="first-audio" preload="auto" src="${esc(t.first.mp3)}"></audio>` : `<b class="hear">Her first words</b>`}
<p class="fw">“${esc(t.first.words)}”</p></div>`
    : ""
}
</div>
<figure class="site" data-testid="clinic-site">
<div class="bar"><i></i><i></i><i></i><span>${esc(siteHost)}</span></div>
<div class="view">${look.shot ? `<img src="${esc(look.shot)}" alt="${esc(c.clinic)}'s website" data-testid="clinic-shot">` : ""}<div class="widget" aria-hidden="true"><span class="dot"></span><span>Call ${esc(who)}<small>${esc(c.clinic)} reception</small></span></div></div>
<figcaption>${esc(who)} on ${esc(siteHost)}, where your patients would find her.</figcaption>
</figure>
</div></section>`;
  return `<!doctype html>
<html lang="en-IE"><head>${brandHead(`${who} · ${c.clinic}'s receptionist`, css + brandCss + lookCss)}${gLink}</head><body>
${brandNav(s?.company ?? "EpicDesk")}
${rep ? `<div class="cbar" data-testid="clinic-bar"><div class="container">${c.brand?.logo ? `<img src="${esc(c.brand.logo)}" alt="${esc(c.clinic)}">` : `<b>${esc(c.clinic)}</b>`}<span>A proof of concept made only for ${esc(c.clinic)}</span></div></div>` : ""}
<main>
${lookHtml}
<section class="hero" aria-labelledby="h2"><div class="container split">
<div>
<h2 id="h2">Your call with ${esc(who)}.</h2>
<p class="lead">We made her for ${esc(c.clinic)} from ${esc(hostOf(site))}. She knows your hours and prices. ${rep ? `Try her for 30 seconds as a patient would. Ask about the offer and she passes you to ${esc(rep)}, our sales rep, in his own voice.` : "Ring her the way a patient would, then tell her what would help the practice most."}</p>
<p class="days" data-testid="trial-days">${esc(daysLine)}</p>
<div class="callapp" data-testid="call-frame">
<div class="ctop" data-testid="call-brand">${c.brand?.logo ? `<img src="${esc(c.brand.logo)}" alt="${esc(c.clinic)}">` : `<span class="mono" aria-hidden="true">${esc(c.clinic.slice(0, 1))}</span>`}<span class="t"><b>${esc(c.clinic)}</b><span>Reception team</span></span><span class="clock" id="clock" aria-label="Call time">00:00</span></div>
<div class="stage">
<div class="ava" id="ava" aria-hidden="true">${esc(who.slice(0, 1))}</div>
<p class="who" id="who-name" data-testid="speaker-name">${esc(who)}</p>
<p class="role" id="who-role" data-testid="speaker-role">${esc(recRole)}</p>
<div class="wave" id="wave-agent" data-testid="level-agent" aria-hidden="true">${"<i></i>".repeat(36)}</div>
<p id="status" role="status">${t.on ? "Getting the line ready…" : "The free days are over."}</p>
</div>
${
  rep
    ? `<div class="two">
<div class="p on" id="p-rec" data-testid="agent-receptionist" data-name="${esc(who)}" data-role="${esc(recRole)}"><i aria-hidden="true">${esc(who.slice(0, 1))}</i><span><b>${esc(who)}</b><span>Your receptionist</span></span></div>
<div class="p" id="p-rep" data-testid="agent-rep" data-name="${esc(rep)}" data-role="${esc(repRole)}"><i aria-hidden="true">${esc(rep.slice(0, 1))}</i><span><b>${esc(rep)}</b><span>Our sales rep</span></span></div>
</div>`
    : ""
}
<div class="you"><span>You</span><div class="wave mine" id="wave-you" data-testid="level-you" aria-hidden="true">${"<i></i>".repeat(48)}</div></div>
<div class="ctrl">
<button id="call" class="btn" data-testid="call-start" disabled>Call ${esc(who)}</button>
<button id="hang" class="btn" data-testid="call-hangup">Hang up</button>
${rep ? `<button id="torep" class="btn btn-quiet" type="button" data-ask="Can you pass me to ${esc(rep)}, the sales rep?" data-testid="ask-rep">Talk to ${esc(rep)} about the offer</button>` : ""}
</div>
<ul id="lines" class="pane" aria-live="polite"></ul>
<p id="trace" class="small" hidden><a data-testid="call-trace" href="#">Your call and what is still to do</a>: this page is yours alone, keep it.</p>
<p class="chan" data-testid="channels">${rep ? "One agent on your phone line, WhatsApp, WhatsApp voice and the web. Here you try the web." : `${esc(who)} answers for the ${esc(c.clinic)} team. Here you try the web.`}</p>
</div>
</div>
<section id="questions" class="qs" data-testid="likely-questions" aria-labelledby="qh">
<h2 id="qh">Try her with what your patients ask</h2>
<p class="small">Tap one to ask it on the call, or say it in your own words.</p>
<ul class="asks">${asks.map((q) => `<li><button type="button" data-ask="${esc(q.ask)}"><span class="t">${esc(q.topic)}</span><span class="q">${esc(q.ask)}</span></button></li>`).join("")}</ul>
</section>
</div></section>
<section id="clinic" class="band mist" aria-labelledby="ch"><div class="container">
<h2 id="ch">What she learned from your website.</h2>
<p class="small" style="margin-top:8px">Read from <a href="${esc(site)}" rel="noopener">${esc(hostOf(site))}</a>${c.trial?.read ? ` on ${esc(dayMonth(`${c.trial.read}T12:00:00Z`))}` : ""}. Anything wrong or missing? Tell her on the call and we fix it.</p>
<div class="practice">
<div><h3>Opening hours</h3>${days.length ? `<ul class="rows">${days.map((d) => `<li><span>${dayEn(d)}</span><span>${c.hours[d].map((r) => r.replace("-", "–")).join(", ")}</span></li>`).join("")}</ul>` : `<p class="small">Not on your website, so she takes a message instead.</p>`}</div>
<div><h3>Treatments</h3><ul class="rows">${c.services.map((x) => `<li><span>${esc(x.name)}</span><span>${esc(x.price)}</span></li>`).join("")}</ul></div>
</div>
</div></section>
${
  s
    ? `<section id="offer" class="band" aria-labelledby="oh"><div class="container price-in">
${euro ? `<div class="figure"><p class="amount">€${esc(euro)}</p><p class="per">a month to keep her</p></div>` : ""}
<div><h2 id="oh">Keep ${esc(who)} with ${esc(s.company)}.</h2>
<ul class="rows">
<li><span>Answers</span><span>Phone, WhatsApp and email</span></li>
<li><span>Setting up</span><span>One 45 minute call with us</span></li>
<li><span>Leaving</span><span>Cancel any month</span></li>
</ul>
<p style="margin-top:24px"><a class="btn" data-testid="trial-keep" href="${esc(publicLinks(c.slug, "").publicPay ?? "activar")}">Keep ${esc(who)}</a></p></div>
</div></section>`
    : ""
}
</main>
${brandFoot({ company: s?.company, contact: s?.contact, legal: s?.legal, note: `You need a microphone. ${who} is an AI assistant and says so. Calls are never recorded: no audio is kept, only the text of the call. ${who} never rings anyone: she only answers. Her diary is not linked to yours yet, so a booking on this trial is a try only.` })}
${callScript(c.slug, "/calls", [...findCustomerTool(c).map((t) => t.name), "free_slots", "book_appointment", "move_appointment", "send_invite", "book_follow_up", "file_ticket", LEARN_TOOL, "qualify_lead", ...(rep ? ["note_for_team"] : [])], who, "", { ui: CALL_UI_EN, trial: t.on, rep })}
<script>
(() => {
  const big = document.getElementById("callnow"), call = document.getElementById("call"), frame = document.querySelector("[data-testid=call-frame]");
  // the big button starts the same call as the call frame's own button, once its line is ready
  big && big.addEventListener("click", () => {
    frame && frame.scrollIntoView({ behavior: "smooth", block: "center" });
    const t0 = Date.now();
    const go = () => { if (!call.disabled) call.click(); else if (Date.now() - t0 < 20000) setTimeout(go, 250); };
    go();
  });
  const hear = document.getElementById("hear"), a = document.getElementById("first-audio");
  hear && a && hear.addEventListener("click", () => { if (a.paused) { a.currentTime = 0; a.play(); hear.classList.add("on"); } else { a.pause(); hear.classList.remove("on"); } });
  a && a.addEventListener("ended", () => hear && hear.classList.remove("on"));
})();
</script></body></html>`;
}
/**
 * fonts a clinic's site uses that Google Fonts serves by name (others fall back to the page's own): our copies of their
 * latin files in the clinic site's fonts folder (scripts/epic_domains/clinics/fonts/gf-*.woff2, OFL), [file, weight].
 */
export const GOOGLE_FONTS: Record<string, [string, string][]> = {
  "Open Sans": [["gf-open-sans.woff2", "400 700"]],
  Lato: [["gf-lato-400.woff2", "400"], ["gf-lato-700.woff2", "700"]],
  "EB Garamond": [["gf-eb-garamond.woff2", "400 700"]],
  Poppins: [["gf-poppins-400.woff2", "400"], ["gf-poppins-700.woff2", "700"]],
  "Cormorant Infant": [["gf-cormorant-infant.woff2", "400 700"]],
  "Gentium Basic": [["gf-gentium-basic-400.woff2", "400"], ["gf-gentium-basic-700.woff2", "700"]],
  Raleway: [["gf-raleway.woff2", "400 700"]],
  Yantramanav: [["gf-yantramanav-400.woff2", "400"], ["gf-yantramanav-700.woff2", "700"]],
  "Source Sans Pro": [["gf-source-sans-pro-400.woff2", "400"], ["gf-source-sans-pro-700.woff2", "700"]],
};

/** the call page's words (Spanish by default; the Catalan intake page passes its own). */
export const CALL_UI_ES = {
  you: "Usted",
  failed: "No se pudo: ",
  again: "Llamar otra vez",
  endedBye: "Llamada terminada. Gracias.",
  ended: "Llamada terminada.",
  ready: "Pulse el botón y hable con normalidad.",
  noLoad: "No se pudo cargar la llamada. Recargue la página.",
  connecting: "Conectando…",
  live: "En línea. Hable cuando quiera.",
  error: "Error: ",
  mic: "Hace falta permiso para el micrófono.",
  noLine: "La línea no se abrió. Pulse el botón para intentarlo otra vez.",
};
export type CallUi = typeof CALL_UI_ES;
export const CALL_UI_CA: CallUi = {
  you: "Vostè",
  failed: "No s'ha pogut: ",
  again: "Tornar a trucar",
  endedBye: "Trucada acabada. Gràcies.",
  ended: "Trucada acabada.",
  ready: "Premi el botó i parli amb normalitat.",
  noLoad: "No s'ha pogut carregar la trucada. Torni a carregar la pàgina.",
  connecting: "Connectant…",
  live: "En línia. Parli quan vulgui.",
  error: "Error: ",
  mic: "Cal permís per al micròfon.",
  noLine: "La línia no s'ha obert. Premeu el botó per tornar-ho a provar.",
};
/** the config's weekday keys as Catalan names, for a Catalan clinic's page. */
const DAYS_CA_OF: Record<string, string> = { lunes: "Dilluns", martes: "Dimarts", miércoles: "Dimecres", jueves: "Dijous", viernes: "Divendres", sábado: "Dissabte", domingo: "Diumenge" };

/** the page's call script: one button, a signed link from \`start\`, the agent's client tools answered by the console.
 * A tool answer carrying `link` (the Catalan intake's written agent) shows it in the page's #made box. */
export function callScript(slug: string, start: string, tools: string[], voice: string, code = "", o: { base?: string; ui?: CallUi; trial?: boolean; rep?: string } = {}): string {
  const ui = o.ui ?? CALL_UI_ES;
  const lib = voiceLib();
  return `<script type="module">
const SLUG = ${JSON.stringify(slug)};
const CODE = ${JSON.stringify(code)} || new URLSearchParams(location.search).get("c") || "";
const INVITE = new URLSearchParams(location.search).get("i") || "";
const TRIAL = ${o.trial ? 'new URLSearchParams(location.search).get("k") || ""' : '""'};
const UI = ${JSON.stringify(ui)};
const base = ${JSON.stringify(o.base ?? clinicCallBase("/api/public/clinic/"))} + SLUG;
const $ = (id) => document.getElementById(id);
const START = ${JSON.stringify(start)};
const btn = $("call"), hang = $("hang"), status = $("status"), list = $("lines");
let conv = null, callId = null, traceUrl = null, lines = [], ended = false, connected = false, guard = null;
// a line that does not come up within this long is ended and the call closed as failed, never left open
const CONNECT_MS = ${CALL_CONNECT_MS};
const say = (t) => (status.textContent = t);
const post = (p, b) => fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b ?? {}) }).then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j?.error?.message || "Error " + r.status); return j; });
// the two-agent demo: who speaks now (the receptionist, or the rep after a hand-over)
const NAMES = [${JSON.stringify(voice)}, ${JSON.stringify(o.rep ?? "")}];
let speaker = 0;
const turn = (n) => { speaker = n; const a = $("p-rec"), b = $("p-rep"), r = $("torep"); if (a && b) { a.classList.toggle("on", n === 0); b.classList.toggle("on", n === 1); const on = n ? b : a; if ($("who-name")) { $("who-name").textContent = on.dataset.name; $("who-role").textContent = on.dataset.role; $("ava").textContent = on.dataset.name.slice(0, 1); } } if (r) r.hidden = n === 1; };
// the call app look (his note e-f575d2): a voice-note level meter for the agent and for you, and the call's clock
const bars = (id) => { const w = $(id); return w ? [...w.children] : []; };
const wa = bars("wave-agent"), wy = bars("wave-you"), ava = $("ava"), clock = $("clock");
const ha = wa.map(() => 0), hy = wy.map(() => 0);
const lvl = (v) => Math.min(1, Math.sqrt(Math.max(0, v || 0)) * 1.5);
const paint = (b, h) => b.forEach((x, i) => (x.style.height = Math.round(8 + h[i] * 92) + "%"));
let meterT = null, clockT = null, t0 = 0;
function meters(on) {
  clearInterval(meterT); clearInterval(clockT); meterT = clockT = null;
  if (!on) { ha.fill(0); hy.fill(0); paint(wa, ha); paint(wy, hy); if (ava) ava.style.setProperty("--lv", 0); return; }
  t0 = Date.now();
  if (clock) clockT = setInterval(() => { const s = Math.floor((Date.now() - t0) / 1000); clock.textContent = String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0"); }, 500);
  if (!wa.length && !wy.length) return;
  meterT = setInterval(() => {
    if (!conv) return;
    let a = 0, y = 0; try { a = lvl(conv.getOutputVolume()); y = lvl(conv.getInputVolume()); } catch {}
    ha.shift(); ha.push(a); hy.shift(); hy.push(y); paint(wa, ha); paint(wy, hy);
    if (ava) ava.style.setProperty("--lv", a.toFixed(2));
  }, 70);
}
const add = (who, text) => { lines.push({ who, text: who === "voice" && speaker ? NAMES[1] + ": " + text : text }); const li = document.createElement("li"); li.className = who; li.innerHTML = "<b></b>"; li.firstChild.textContent = who === "voice" ? NAMES[speaker] : UI.you; li.append(text); list.append(li); if (list.classList.contains("pane")) list.scrollTop = list.scrollHeight; else li.scrollIntoView({ block: "nearest" }); };
const made = (l) => { const m = $("made"); if (!m || !l) return; const a = m.querySelector("a"); a.href = l; m.hidden = false; };
const tool = (name) => async (args) => { try { const j = await post("/calls/" + callId + "/tool", { name, args }); made(j.link); return j.result; } catch (e) { return UI.failed + e.message; } };
function finish(reason) {
  if (ended) return; ended = true; clearTimeout(guard); meters(false);
  if (callId) navigator.sendBeacon(base + "/calls/" + callId + "/end", JSON.stringify({ reason, transcript: lines }));
  hang.style.display = "none"; btn.style.display = "block"; btn.disabled = false; btn.textContent = UI.again;
  if (traceUrl) { const t = $("trace"); t.querySelector("a").href = traceUrl; t.hidden = false; }
  say(reason === "bye" ? UI.endedBye : UI.ended);
}
let Conversation = null, cur = null;
// the call names its ElevenLabs conversation on the server, tried three times: a lost bind hid a real call from the
// server's read-back, which closes an abandoned call with ElevenLabs' own record of it
let bound = null;
function bindConv(id, cv) { if (!id || !cv || bound === id + cv) return; bound = id + cv; const go = (n) => post("/calls/" + id + "/conversation", { conversation: cv }).catch(() => n > 1 && setTimeout(() => go(n - 1), 1500)); go(3); }
import(${JSON.stringify(lib.client)}).then((m) => { Conversation = m.Conversation; btn.disabled = false; say(UI.ready); }).catch(() => say(UI.noLoad));
btn.onclick = async () => {
  btn.disabled = true; ended = false; connected = false; conv = null; callId = null; traceUrl = null; lines = []; list.textContent = ""; turn(0); say(UI.connecting);
  const mine = {}; cur = mine;
  try {
    await navigator.mediaDevices.getUserMedia({ audio: true }).then((s) => s.getTracks().forEach((t) => t.stop()));
    const s = await post(START, Object.assign({}, CODE ? { code: CODE } : {}, INVITE ? { invite: INVITE } : {}, TRIAL ? { trial: TRIAL } : {}));
    callId = s.call; traceUrl = s.trace ? new URL(s.trace, new URL(base, location.href)).href : null; $("trace").hidden = true;
    // a session that neither connects nor fails (it hung while connecting) is ended here, with why
    clearTimeout(guard);
    guard = setTimeout(() => { if (cur !== mine || connected || ended) return; if (conv) conv.endSession().catch(() => {}); finish("failed: no line in " + Math.round(CONNECT_MS / 1000) + " s"); say(UI.noLine); }, CONNECT_MS);
    const cv = await Conversation.startSession({
      signedUrl: s.signedUrl,
      connectionType: "websocket",${lib.worklet ? `
      libsampleratePath: ${JSON.stringify(lib.worklet)},` : ""}
      clientTools: Object.fromEntries(${JSON.stringify(tools)}.map((n) => [n, tool(n)])),
      // her tools run on the server: the page names this call's conversation so their steps land on this call
      onConnect: (x) => { if (cur !== mine || ended) return; connected = true; clearTimeout(guard); btn.style.display = "none"; hang.style.display = "block"; say(UI.live); meters(true); bindConv(callId, (x && x.conversationId) || (conv && conv.getId && conv.getId())); },
      onMessage: (m) => { const t = (m.message || "").replace(/\\[[a-z ]{2,20}\\]\\s*/g, "").trim(); if (t.replace(/[.\\s…]/g, "") && !(m.role === "user" && lines.length && lines[lines.length - 1].who === "caller" && lines[lines.length - 1].text === t)) add(m.role === "user" ? "caller" : "voice", t); if (m.role !== "user" && queued) { const q = queued; queued = ""; setTimeout(() => ask(q), 400); } },
      onDisconnect: (d) => cur === mine && finish(d && d.reason === "agent" ? "bye" : d && d.reason === "user" ? "hangup" : "line_dropped"),
      onError: (m) => say(UI.error + m),
      onAgentToolResponse: (r) => { if (NAMES[1] && r && r.tool_name === "transfer_to_agent" && !r.is_error) turn(speaker ? 0 : 1); },
    });
    // the guard (or the page) already gave up on this call: the late session is ended, never left talking
    if (cur !== mine || ended) { cv.endSession().catch(() => {}); return; }
    conv = cv;
    if (connected) bindConv(callId, cv.getId && cv.getId());
  } catch (e) {
    if (cur !== mine) return;
    // a call opened on the server whose line never came up is closed as failed, with why, never left open
    if (callId && !ended) { if (conv) conv.endSession().catch(() => {}); finish(("failed: " + ((e && e.message) || "no connection")).slice(0, 40)); }
    say(e.message && /Permission|NotAllowed/i.test(e.name + e.message) ? UI.mic : e.message); btn.disabled = false;
  }
};
hang.onclick = () => { if (conv) conv.endSession().catch(() => {}); finish("hangup"); };
// a likely question tapped (the English demo page): asked on the live call, or the call starts and it is asked after the greeting
let queued = "";
function ask(q) { if (conv && !ended && hang.style.display === "block") { try { conv.sendUserMessage(q); add("caller", q); } catch (e) { say(UI.error + e.message); } } else { queued = q; if (!btn.disabled) btn.click(); } }
document.querySelectorAll("[data-ask]").forEach((b) => (b.onclick = () => ask(b.dataset.ask)));
// the page closed while the call was still connecting ends it too (before, only a live call was closed)
addEventListener("pagehide", () => { if (callId && !ended) { if (conv) conv.endSession().catch(() => {}); finish("left"); } });
</script>`;
}

/** the clinic's private set-up page (clinicSetup.ts): one button to the set-up assistant, and what its file holds now. */
function setupPage(c: Clinic, k: string): string {
  const who = c.receptionist ?? "su recepcionista";
  const have = c.objectives ?? [];
  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex"><title>${esc(`Puesta en marcha · ${c.clinic}`)}</title>
<style>
${clinicFonts(PAGE_CSS)}
ol.obj{margin:0;padding-left:20px}ol.obj li{margin:0 0 8px}
</style></head><body><main>
<span class="tag">Puesta en marcha · solo para su clínica</span>
<h1>${esc(c.clinic)}: diez minutos para poner en marcha a ${esc(who)}</h1>
<p class="punch">Una llamada: le contamos cómo trabaja, usted dice qué quiere conseguir con ella y vemos qué falta conectar. Lo que acuerden queda escrito en la ficha de su clínica.</p>
<div class="flow" aria-hidden="true">${["Aprender", "Sus objetivos", "Conectar"].map((f) => `<span>${esc(f)}</span>`).join("<i>→</i>")}</div>
<button id="call" data-testid="call-start" disabled>Empezar la puesta en marcha</button>
<button id="hang" data-testid="call-hangup">Colgar</button>
<p id="status" role="status">Preparando la línea…</p>
<ul id="lines" aria-live="polite"></ul>
<p id="trace" class="small" hidden><a data-testid="call-trace" href="#">Su llamada y lo que queda pendiente</a>: esta página es solo suya, guárdela.</p>
<section id="objectives" data-testid="setup-objectives"><h2>Sus objetivos para ${esc(who)}</h2>
${
  have.length
    ? `<ol class="obj">${have.map((o) => `<li>${esc(sayObjective(o))}</li>`).join("")}</ol><p class="small">Escritos en su llamada de puesta en marcha${c.objectivesAt ? ` del ${esc(c.objectivesAt.slice(0, 10))}` : ""}. Llame otra vez para cambiarlos.</p>`
    : `<p class="small">Aún ninguno: los apunta la llamada.</p>`
}
</section>
<p class="small" style="margin-top:24px">${c.madeUp ? "Clínica de demostración, inventada. " : ""}Necesita micrófono. No guardamos el audio, solo el texto de la llamada. Este enlace es solo para su clínica: no lo comparta.</p>
</main>
${callScript(c.slug, `/setup/calls?k=${encodeURIComponent(k)}`, ["add_objective", "confirm_objectives", "add_role", "confirm_roles", "set_greeting", "file_ticket"], "Asistente")}</body></html>`;
}

/**
 * A clinic's public address (sites().clinicDemoUrl): the pages a clinic opens are served
 * there by the hosted layer's router (traefik/agent-team-voice-clinic.yml), never on the private console address.
 *   /clinics/<slug>/activar              the payment page (clinicPlan.ts)
 *   /clinics/<slug>/puesta-en-marcha?k=  the set-up call (clinicSetup.ts)
 *   /carta/<CODE>                        the posted letter's call page (clinicLetters.ts)
 */
export const clinicPublicBase = () => (process.env.CONSOLE_CLINIC_DEMO_URL ?? sites().clinicDemoUrl ?? "").replace(/\/+$/, "");
/** a trial clinic's magic link on the public address (the console's own path when no public address is set):
 * <public>/clinics/<slug>?k=<key>, no "trial" in the address the clinic sees; the old <public>/clinics/<slug>/trial?k=
 * redirects there (the hosted layer's router). */
export function publicTrial(slug: string, trialLink: string): string {
  const base = clinicPublicBase();
  const q = trialLink.includes("?") ? trialLink.slice(trialLink.indexOf("?")) : "";
  return base ? `${base}/clinics/${slug}${q}` : trialLink;
}
/** the two-sided demo's private link on the public address: <public>/clinics/<slug>/demo?k=<key>. */
export function publicDemo(slug: string, link: string): string {
  const base = clinicPublicBase();
  const q = link.includes("?") ? link.slice(link.indexOf("?")) : "";
  return base ? `${base}/clinics/${slug}/demo${q}` : link;
}
export function publicLinks(slug: string, setupLink: string): { publicSetup?: string; publicPay?: string } {
  const base = clinicPublicBase();
  if (!base) return {};
  const q = setupLink.includes("?") ? setupLink.slice(setupLink.indexOf("?")) : "";
  return { publicSetup: `${base}/clinics/${slug}/puesta-en-marcha${q}`, publicPay: `${base}/clinics/${slug}/activar` };
}
