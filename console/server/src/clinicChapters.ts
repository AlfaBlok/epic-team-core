import fs from "node:fs";
import path from "node:path";
import type { DB } from "./db.js";
import type { Clinic } from "./clinicDemo.js";
import type { ClinicTicket } from "./clinicFollowUp.js";
import { brandFoot, brandHead, brandNav } from "./clinicBrand.js";
import type { LearnProposal } from "./clinicLearn.js";
import type { Feedback, ProtocolResult } from "./clinicLearner.js";
import type { Learning } from "./learnings.js";

/**
 * EpicDesk Clinic's own chapters: Customers, Training and the Monday briefing (the owner's mock-up deck, 29 Nov:
 * "She remembers a caller; you get Monday's briefing").
 *
 *   a call ──▶ find_customer(name) ──▶ Customers: one record per person, every earlier call and booking on it
 *        │                                    └─▶ she greets a returning caller by name and knows their booking
 *        ├──▶ Training: what the practice taught her (the clinic file's `training`, each with where it came from),
 *        │              measured each week: calls answered, booked, callers she remembered, questions she could not answer
 *        └──▶ the Monday briefing: the same week, one WhatsApp picture to the owner (a briefing script in the home repo)
 *
 * The chapters are the ones of EpicDesk Clinic's product file (docs/totems/epic-desk-clinic.json `wheel.tabs`, kind data), the
 * same map every product has. Memory is on for the made-up demo clinics, and for a practice whose clinic file says
 * `"memory": "calls"`: she then recalls a caller from her OWN earlier calls, by the name
 * said on them. Either way a call never makes, fills or changes a customer record (the owner, vn_9fe9b8c4: "we don't
 * update any records"); the name is kept on the call itself, next to its transcript.
 */

/** a customer's record carries at most this many earlier calls. */
export const RECORD_CALLS = 3;
/** the week the measures and the briefing read. */
export const WEEK_MS = 7 * 86_400_000;

export interface ChapterTab {
  id: string;
  label: string;
  kind?: string;
  holds?: string;
}
/** the chapters drawn when the product file cannot be read: the deck's four. */
export const DEFAULT_TABS: ChapterTab[] = [
  { id: "agent", label: "Agent" },
  { id: "customers", label: "Customers" },
  { id: "calls", label: "Calls" },
  { id: "training", label: "Training" },
];

/** EpicDesk Clinic's own chapters, read from its product file in the home repo (docs/totems/epic-desk-clinic.json). */
export function clinicTabs(home: string | undefined): ChapterTab[] {
  if (!home) return DEFAULT_TABS;
  try {
    // the product was renamed EpicDesk Clinic; a checkout not yet pulled still has the old file name
    const dir = path.join(home, "docs", "totems");
    const file = ["epic-desk-clinic.json", "epic-clinic.json"].map((n) => path.join(dir, n)).find((f) => fs.existsSync(f)) ?? path.join(dir, "epic-desk-clinic.json");
    const f = JSON.parse(fs.readFileSync(file, "utf8")) as { wheel?: { tabs?: ChapterTab[] } };
    const own = (f.wheel?.tabs ?? []).filter((t) => t.kind === "data" && t.id && t.label);
    return own.length ? own : DEFAULT_TABS;
  } catch {
    return DEFAULT_TABS;
  }
}

/** memory is on for the made-up demo clinics and for a practice whose clinic file says `"memory": "calls"`. */
export const remembers = (c: Pick<Clinic, "madeUp" | "memory">) => !!c.madeUp || c.memory === "calls";

export function ensureCustomerTables(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS clinic_customers (
      slug TEXT NOT NULL,
      key TEXT NOT NULL,
      name TEXT NOT NULL,
      first_at TEXT NOT NULL,
      last_at TEXT NOT NULL,
      calls INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (slug, key)
    );
  `);
  const cols = (db.prepare("PRAGMA table_info(clinic_calls)").all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes("customer")) db.exec("ALTER TABLE clinic_calls ADD COLUMN customer TEXT");
  // who the caller said they were, on the call itself (her own memory of the call, never a customer record)
  if (!cols.includes("caller")) db.exec("ALTER TABLE clinic_calls ADD COLUMN caller TEXT");
}

/** one person's key: the name as said, lower case, no accents or punctuation ("Mary Dale" = "mary dale."). */
export const customerKey = (name: string) =>
  name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);

/**
 * The caller says they are this person. The name is kept on this call (her own memory of it, `caller`), and the call
 * points at the record staff already keep under that name when there is one (`customer`); nothing else: a call never
 * makes a customer, never adds to one, never counts on one (the owner, vn_9fe9b8c4: "I can say I'm Mrs. Dobfire ...
 * we don't update any records"). Known = staff keep a record of that name, or she has an earlier call under it.
 */
export function knowCaller(db: DB, slug: string, call: string, name: string): { key: string; known: boolean } | undefined {
  const key = customerKey(name);
  if (key.length < 2) return undefined;
  db.prepare("UPDATE clinic_calls SET caller = ? WHERE id = ?").run(key, call);
  const kept = !!db.prepare("SELECT 1 FROM clinic_customers WHERE slug = ? AND key = ?").get(slug, key);
  if (kept) db.prepare("UPDATE clinic_calls SET customer = ? WHERE id = ?").run(key, call);
  const before = !!db.prepare("SELECT 1 FROM clinic_calls WHERE slug = ? AND id != ? AND (customer = ? OR caller = ?) LIMIT 1").get(slug, call, key, key);
  return { key, known: kept || before };
}

interface Booking {
  call_id: string;
  kind: string;
  date?: string;
  time?: string;
  data: string;
  at: string;
}
const one = (s: string) => s.replace(/\s+/g, " ").trim();
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const MONTHS_EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS_EN = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS_ES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const DAYS_ES = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
/** "Thursday 3 December" / "jueves 3 de diciembre" from YYYY-MM-DD (or an ISO time). */
export const sayDay = (iso: string, en = true) => {
  const d = new Date(`${iso.slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return en ? `${DAYS_EN[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS_EN[d.getUTCMonth()]}` : `${DAYS_ES[d.getUTCDay()]} ${d.getUTCDate()} de ${MONTHS_ES[d.getUTCMonth()]}`;
};

/** a person's appointments at the clinic: booked under their name (on any call), soonest first. */
function appointmentsOf(db: DB, slug: string, key: string): { date: string; time: string; service: string; call: string }[] {
  return (db.prepare("SELECT call_id, date, time, data FROM clinic_bookings WHERE slug = ? AND kind = 'appointment' ORDER BY date, time").all(slug) as Booking[])
    .map((b) => ({ b, d: JSON.parse(b.data) as { name?: string; service?: string } }))
    .filter(({ d }) => customerKey(d.name ?? "") === key)
    .map(({ b, d }) => ({ date: b.date ?? "", time: b.time ?? "", service: d.service || "appointment", call: b.call_id }));
}

export interface CustomerCall {
  id: string;
  startedAt: string;
  asked: string[];
  booked: string[];
  tickets: string[];
}
/** a person's earlier calls (not this one), newest first, each with what they asked, what was booked and noted. */
export function earlierCalls(db: DB, slug: string, key: string, except = "", limit = RECORD_CALLS): CustomerCall[] {
  const rows = db.prepare("SELECT id, started_at, transcript FROM clinic_calls WHERE slug = ? AND (customer = ? OR caller = ?) AND id != ? ORDER BY started_at DESC LIMIT ?").all(slug, key, key, except, limit) as {
    id: string;
    started_at: string;
    transcript?: string;
  }[];
  const hasTickets = !!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'clinic_tickets'").get();
  return rows.map((r) => {
    const lines = r.transcript ? (JSON.parse(r.transcript) as { who: string; text: string }[]) : [];
    const booked = (db.prepare("SELECT kind, date, time, data FROM clinic_bookings WHERE call_id = ? AND kind = 'appointment' ORDER BY at").all(r.id) as Booking[]).map((b) => {
      const d = JSON.parse(b.data) as { service?: string };
      return `${d.service || "appointment"} on ${sayDay(b.date ?? "")} at ${b.time}`;
    });
    const tickets = hasTickets ? (db.prepare("SELECT need FROM clinic_tickets WHERE call_id = ? ORDER BY opened_at").all(r.id) as { need: string }[]).map((t) => t.need) : [];
    return {
      id: r.id,
      startedAt: r.started_at,
      asked: lines
        .filter((l) => l.who === "caller")
        .map((l) => cut(one(l.text), 140))
        .filter((t) => t.split(" ").length > 2)
        .slice(0, 3),
      booked,
      tickets,
    };
  });
}

/** what find_customer answers: the person's record, short, for the receptionist to use (never to read out). */
export function callerRecord(db: DB, slug: string, key: string, name: string, call: string, isNew: boolean, today: string, en: boolean, own = false): string {
  name = name.trim().replace(/[.,;!?]+$/, "");
  const calls = earlierCalls(db, slug, key, call);
  const next = appointmentsOf(db, slug, key).filter((a) => a.date >= today && a.call !== call);
  // a practice that remembers only its own calls keeps no Customers: say so without naming them
  if (own && (isNew || (!calls.length && !next.length)))
    return en
      ? `New caller: you have no earlier call with ${name}, so you have not spoken before. Nothing is added to the practice's records. Look after them as usual and do not ask their name again.`
      : `Persona nueva: no hay ninguna llamada anterior con ${name}, así que no han hablado antes. No se añade nada a las fichas de la clínica. Atiéndala como siempre y no vuelva a pedir el nombre.`;
  if (isNew || (!calls.length && !next.length))
    return en
      ? `New caller: ${name} is not in Customers, so you have not spoken before. Nothing is added to Customers: the practice keeps its own records. Look after them as usual, take what they need as a note for the team, and do not ask their name again.`
      : `Persona nueva: ${name} no está en Clientes, así que no han hablado antes. No se añade nada a Clientes: la clínica lleva sus propias fichas. Atiéndala como siempre, apunte lo que necesita como nota para el equipo y no vuelva a pedir el nombre.`;
  const lines = calls.map((c) => {
    const parts = [en ? `Call on ${sayDay(c.startedAt)}` : `Llamada del ${sayDay(c.startedAt, false)}`];
    if (c.asked.length) parts.push(en ? `they said: "${c.asked.join(" / ")}"` : `dijo: "${c.asked.join(" / ")}"`);
    if (c.booked.length) parts.push(en ? `booked: ${c.booked.join("; ")}` : `reservado: ${c.booked.join("; ")}`);
    if (c.tickets.length) parts.push(en ? `noted for the team: ${c.tickets.join("; ")}` : `apuntado para el equipo: ${c.tickets.join("; ")}`);
    return `- ${parts.join(". ")}.`;
  });
  const appts = next.map((a) => (en ? `- ${a.service} on ${sayDay(a.date)} at ${a.time}` : `- ${a.service} el ${sayDay(a.date, false)} a las ${a.time}`));
  return en
    ? [
        `Known caller: ${name}. You have spoken before. Greet them back by name, warmly, as someone you know, and use what follows when it helps. Never read it all out and never ask again what is here.`,
        ...(appts.length ? ["Their appointments:", ...appts] : []),
        ...(lines.length ? ["Earlier calls, newest first:", ...lines] : []),
      ].join("\n")
    : [
        `Persona conocida: ${name}. Ya han hablado antes. Salúdela por su nombre, con cercanía, como a alguien que conoce, y use lo que sigue cuando ayude. Nunca lo lea entero ni vuelva a preguntar lo que ya está aquí.`,
        ...(appts.length ? ["Sus citas:", ...appts] : []),
        ...(lines.length ? ["Llamadas anteriores, la más reciente primero:", ...lines] : []),
      ].join("\n");
}

/** the receptionist's instructions for known callers (only on a clinic that remembers). */
/** a name said while picking a time once took the receptionist off the booking (book_appointment missed 3 in 10 on
 * the routine tool test: she looked the caller up and asked for a phone instead); "carry on in the same turn" made it
 * 10 in 10. Asking the name first took her off free_slots the same way (3 in 10); "only after you have done what they
 * asked" made it 10 in 10. */
export function customersPrompt(c: Pick<Clinic, "madeUp" | "memory" | "lang">): string[] {
  if (!remembers(c)) return [];
  return c.lang === "en"
    ? [
        "",
        "# Callers you know (Customers)",
        'You remember the people who ring. As soon as the caller gives their name, call find_customer with it, silently, before you answer, then in the same turn carry on with what they asked: if they just picked a time, call book_appointment next. If they have not said it by their second turn, ask once, naturally: "And who am I speaking with?", but only after you have done what they asked (look up the times first): never instead of a tool.',
        "If find_customer says you have spoken before, greet them back by name and use what it says (their appointment, what they asked last time) when it helps, without reading it out. If it says they are new, carry on as usual. Never ask their name twice.",
      ]
    : [
        "",
        "# Las personas que ya conoce (Clientes)",
        'Usted recuerda a quien llama. En cuanto la persona diga su nombre, llame a find_customer con él, en silencio, antes de contestar, y en ese mismo turno siga con lo que pidió: si acaba de elegir una hora, llame después a book_appointment. Si en su segundo turno aún no lo ha dicho, pregúntelo una vez, con naturalidad: "¿Con quién hablo?", pero solo después de hacer lo que pidió (primero busque las horas): nunca en lugar de una herramienta.',
        "Si find_customer dice que ya han hablado, salúdela por su nombre y use lo que dice (su cita, lo que preguntó la última vez) cuando ayude, sin leerlo. Si dice que es nueva, siga como siempre. Nunca pregunte el nombre dos veces.",
      ];
}

/** the tool the receptionist calls with the caller's name (only on a clinic that remembers). */
export const findCustomerTool = (c: Pick<Clinic, "madeUp" | "memory" | "lang">) =>
  !remembers(c)
    ? []
    : c.lang === "en"
      ? [
          {
            name: "find_customer",
            description: c.madeUp
              ? "Looks the caller up in the practice's Customers by their name: whether you have spoken before, their appointments and earlier calls. Call it silently as soon as they give their name."
              : "Looks the caller up in your own earlier calls by their name: whether you have spoken before, what they asked and what was booked. Call it silently as soon as they give their name.",
            parameters: { properties: { name: { type: "string", description: "the caller's name as they said it" } }, required: ["name"] },
          },
        ]
      : [
          {
            name: "find_customer",
            description: c.madeUp
              ? "Busca a la persona en Clientes de la clínica por su nombre: si ya han hablado, sus citas y sus llamadas anteriores. Llámela en silencio en cuanto diga su nombre."
              : "Busca a la persona en sus propias llamadas anteriores por su nombre: si ya han hablado, lo que pidió y lo reservado. Llámela en silencio en cuanto diga su nombre.",
            parameters: { properties: { name: { type: "string", description: "el nombre de la persona tal como lo dijo" } }, required: ["name"] },
          },
        ];

/** what the practice taught her, as prompt lines (the clinic file's `training`). */
export function trainingPrompt(c: Pick<Clinic, "training" | "lang">): string[] {
  if (!c.training?.length) return [];
  return [c.lang === "en" ? "What the practice taught you (follow it on every call):" : "Lo que la clínica le ha enseñado (sígalo en cada llamada):", ...c.training.map((t) => `- ${t.lesson}`)];
}

// ---------- the week: the measures behind Training and the briefing ----------

export interface ClinicWeek {
  from: string;
  to: string;
  calls: number;
  answered: number;
  booked: number;
  remembered: number;
  rememberedNames: string[];
  couldNot: string[];
  waiting: number;
  customers: number;
}

/** the last seven days of a clinic's receptionist: what Training is measured by and what the briefing says. */
export function clinicWeek(db: DB, slug: string, now: number, tickets?: (slug: string, call: string) => ClinicTicket[]): ClinicWeek {
  const from = new Date(now - WEEK_MS).toISOString();
  const to = new Date(now).toISOString();
  const calls = db.prepare("SELECT id, transcript, customer, started_at FROM clinic_calls WHERE slug = ? AND kind = 'reception' AND started_at > ? ORDER BY started_at").all(slug, from) as {
    id: string;
    transcript?: string;
    customer?: string;
    started_at: string;
  }[];
  const answered = calls.filter((r) => r.transcript && (JSON.parse(r.transcript) as { who: string }[]).some((l) => l.who === "voice")).length;
  const booked = (db.prepare("SELECT COUNT(*) n FROM clinic_bookings WHERE slug = ? AND kind = 'appointment' AND at > ?").get(slug, from) as { n: number }).n;
  // a returning caller she recognised: a call put on a customer who had a call before it
  const back = calls.filter((r) => r.customer && (db.prepare("SELECT COUNT(*) n FROM clinic_calls WHERE slug = ? AND customer = ? AND started_at < ?").get(slug, r.customer, r.started_at) as { n: number }).n > 0);
  const names = [...new Set(back.map((r) => (db.prepare("SELECT name FROM clinic_customers WHERE slug = ? AND key = ?").get(slug, r.customer) as { name: string } | undefined)?.name ?? r.customer!))];
  const hasTickets = !!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'clinic_tickets'").get();
  const opened = hasTickets ? (db.prepare("SELECT call_id, need FROM clinic_tickets WHERE slug = ? AND opened_at > ? ORDER BY opened_at").all(slug, from) as { call_id: string; need: string }[]) : [];
  const open = tickets ? [...new Set(opened.map((t) => t.call_id))].flatMap((c) => tickets(slug, c)).filter((t) => !/^(hecho|done)/i.test(t.status)).length : opened.length;
  const customers = (db.prepare("SELECT COUNT(*) n FROM clinic_customers WHERE slug = ?").get(slug) as { n: number }).n;
  return { from, to, calls: calls.length, answered, booked, remembered: back.length, rememberedNames: names, couldNot: opened.map((t) => t.need), waiting: open, customers };
}

/** the Monday briefing's lines: the same week, plain, for the owner's WhatsApp and the page's Briefing part. */
export function briefingLines(c: Pick<Clinic, "clinic" | "receptionist" | "madeUp">, w: ClinicWeek): { title: string; rows: [string, string][]; caption: string } {
  const who = c.receptionist ?? "Your receptionist";
  const rows: [string, string][] = [
    ["Calls answered", `${w.answered} of ${w.calls}`],
    ["Appointments booked", String(w.booked)],
    ["Callers she remembered", String(w.remembered)],
    ["Questions she could not answer", String(w.couldNot.length)],
    ["Waits on you", w.waiting === 1 ? "1 question" : `${w.waiting} questions`],
  ];
  const title = `${c.clinic}: ${who}'s week`;
  const caption = [
    `${title}${c.madeUp ? " (demo clinic, made-up calls)" : ""}`,
    ...rows.map(([k, v]) => `${k}: ${v}`),
    ...(w.couldNot.length ? [`To teach her next: ${w.couldNot.slice(0, 3).map((n) => cut(one(n), 90)).join(" · ")}`] : []),
  ].join("\n");
  return { title, rows, caption };
}

// ---------- the chapters page ----------

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
/** the learner's fit check on a proposal card: fits, conflicts or needs a line updated, with that line. */
function fitBox(checks: LearnProposal["checks"]): string {
  const k = checks?.find((x) => x.fit);
  if (!k?.fit) return "";
  return `<p class="fit fit-${k.fit.verdict}" data-testid="learner-fit" data-fit="${k.fit.verdict}"><b>Checked against her objectives, plan and the Blueprint</b>${esc(k.text)}</p>`;
}
const when = (iso: string) => `${sayDay(iso)}, ${iso.slice(11, 16)}`;

export interface ChaptersData {
  tabs: ChapterTab[];
  week: ClinicWeek;
  customers: { name: string; key: string; calls: number; firstAt: string; lastAt: string; next?: string }[];
  calls: { id: string; startedAt: string; who?: string; reason?: string; lines: number; booked: number; tickets: number; first?: string }[];
  /** the front desk's inbox (the owner's note, 2 Dec 2026: "a reception ourselves live ... with an inbox behind it"): one
   * card per call a caller spoke on, green when the agent settled it, a task when it needs a person. */
  inbox: InboxCard[];
  voice: string;
  /** what she proposed to learn on her calls, waiting on a person: the inbox shows each first, to approve,
   * edit or reject; only an approved one reaches her Learnings. */
  proposals?: LearnProposal[];
  /** her Learnings chapter, newest first: what the practice approved. */
  learned?: Learning[];
  /** the feedback people gave on her calls, newest first, with what the learner did. */
  feedback?: Feedback[];
  /** each call against her protocol, rule by rule (clinicLearner.ts protocolChecks). */
  protocol?: { call: string; at: string; checks: ProtocolResult[] }[];
  /** each learning's proof: carried by the next call's instructions, and heard in her words. */
  proof?: { text: string; at: string; state: "waiting" | "carried" | "missing"; call?: string; callAt?: string; heardOn?: string; live?: "carried" | "missing" }[];
}
export interface InboxCard {
  /** the newest call of this caller */
  call: string;
  /**
   * every call of this caller on the card, newest first (E948-S244, his note e-25438b, 3 Dec: "if the same caller calls three
   * times, is this three tickets or is it one ticket saying that she called three times? ... it's one ticket"). */
  calls: string[];
  at: string;
  state: "task" | "settled";
  /** who called, in their words (a lead's "who" and clinic, a follow-up's name), or "not said". */
  who: string;
  /** what they wanted: a lead's asks, else the caller's first words. */
  asked: string;
  /** what the agent did (settled) or what the team must do (task), one line each. */
  lines: string[];
  /** the newest call's transcript, line by line (the owner: "you can actually see the transcript of how it was handled"). */
  transcript?: { who: string; text: string }[];
}

/** how many calls the inbox reads, newest first. */
export const INBOX_CALLS = 30;

/** the inbox of one clinic's front desk: each caller with words is one card (one caller three times is one card saying
 * three calls, E948-S244); a ticket still open or a call-back someone asked for on any of their calls makes it a task,
 * everything else the agent settled on the call. A caller is known by their kept record (the call's `customer`), else by
 * the name they gave; a caller who gave no name stays one card per call. */
export function inboxCards(db: DB, slug: string, tickets?: (slug: string, call: string) => ClinicTicket[]): InboxCard[] {
  const rows = db.prepare("SELECT id, started_at, transcript, customer FROM clinic_calls WHERE slug = ? AND kind = 'reception' ORDER BY started_at DESC LIMIT ?").all(slug, INBOX_CALLS) as {
    id: string;
    started_at: string;
    transcript: string | null;
    customer: string | null;
  }[];
  const out: InboxCard[] = [];
  const byCaller = new Map<string, InboxCard>();
  for (const r of rows) {
    const whole = r.transcript ? (JSON.parse(r.transcript) as { who: string; text: string }[]) : [];
    const said = whole.filter((l) => l.who === "caller" && one(l.text));
    const books = (db.prepare("SELECT kind, date, time, data FROM clinic_bookings WHERE call_id = ? ORDER BY at").all(r.id) as { kind: string; date?: string; time?: string; data: string }[]).map((b) => ({
      ...b,
      d: JSON.parse(b.data) as Record<string, string | undefined>,
    }));
    if (!said.length && !books.length) continue; // a press nobody spoke on is no message
    const lead = books.find((b) => b.kind === "lead")?.d;
    const follow = books.filter((b) => b.kind === "follow_up").map((b) => b.d);
    const open = (tickets?.(slug, r.id) ?? []).filter((t) => !/^(hecho|done)/i.test(t.status));
    const real = (v?: string) => (v && !/^(not said|no lo dijo|none|n\/a)$/i.test(v.trim()) ? one(v) : "");
    const who = [real(follow[0]?.name) || real(lead?.who), real(follow[0]?.clinic) || real(lead?.clinic)].filter(Boolean).join(", ") || "not said";
    const asked = cut(real(lead?.asks) || one(said[0]?.text ?? ""), 160) || "no words";
    const lines: string[] = [
      ...follow.map((f) => `Call ${real(f.name) || "them"} back${real(f.when) ? `, ${real(f.when)}` : ""}${real(f.contact) ? ` on ${real(f.contact)}` : ""}${real(f.needs) ? `: ${cut(real(f.needs), 120)}` : ""}`),
      ...open.map((t) => `Answer: ${cut(one(t.need), 140)}${t.due ? `, promised by ${sayDay(t.due)}` : ""}`),
    ];
    const state = lines.length ? "task" : "settled";
    if (!lines.length) {
      for (const b of books.filter((x) => x.kind === "appointment")) lines.push(`Booked ${b.d.service || "an appointment"} for ${b.d.name ?? "them"}, ${sayDay(b.date ?? "")} at ${b.time}`);
      if (real(lead?.answer)) lines.push(`Their answer: ${cut(real(lead?.answer), 80)}`);
      if (!lines.length) lines.push("Answered on the call");
    }
    const name = real(follow[0]?.name) || real(lead?.who);
    const key = r.customer || (name ? customerKey(name) : "");
    const had = key ? byCaller.get(key) : undefined;
    if (!had) {
      const card: InboxCard = { call: r.id, calls: [r.id], at: r.started_at, state, who, asked, lines, transcript: whole };
      out.push(card);
      if (key) byCaller.set(key, card);
      continue;
    }
    // an older call of a caller already on a card (rows come newest first): the same card, one more call on it
    had.calls.push(r.id);
    if (state === "task" && had.state === "settled") had.lines = [];
    if (state === "task" || had.state === "settled") for (const l of lines) if (!had.lines.includes(l)) had.lines.push(l);
    if (state === "task") had.state = "task";
    if (had.who === "not said" && who !== "not said") had.who = who;
  }
  return out;
}

/** the customers and the last calls of a clinic, for its chapters page. */
export function chaptersData(db: DB, c: Clinic, now: number, tabs: ChapterTab[], voice: string, tickets?: (slug: string, call: string) => ClinicTicket[]): ChaptersData {
  const today = new Date(now).toISOString().slice(0, 10);
  const customers = (db.prepare("SELECT key, name, calls, first_at, last_at FROM clinic_customers WHERE slug = ? ORDER BY last_at DESC LIMIT 50").all(c.slug) as any[]).map((r) => {
    const next = appointmentsOf(db, c.slug, r.key).find((a) => a.date >= today);
    // the record is the practice's, never touched by a call: its calls are counted from the calls that point at it
    const seen = db.prepare("SELECT COUNT(*) n, MAX(started_at) last FROM clinic_calls WHERE slug = ? AND customer = ?").get(c.slug, r.key) as { n: number; last?: string };
    const lastAt = seen.last && seen.last > r.last_at ? seen.last : r.last_at;
    return { name: r.name, key: r.key, calls: Math.max(r.calls, seen.n), firstAt: r.first_at, lastAt, ...(next ? { next: `${next.service}, ${sayDay(next.date)} at ${next.time}` } : {}) };
  });
  const hasTickets = !!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'clinic_tickets'").get();
  const calls = (db.prepare("SELECT c.id, c.started_at, c.reason, c.transcript, k.name FROM clinic_calls c LEFT JOIN clinic_customers k ON k.slug = c.slug AND k.key = c.customer WHERE c.slug = ? AND c.kind = 'reception' ORDER BY c.started_at DESC LIMIT 12").all(c.slug) as any[]).map((r) => {
    const lines = r.transcript ? (JSON.parse(r.transcript) as { who: string; text: string }[]) : [];
    return {
      id: r.id,
      startedAt: r.started_at,
      ...(r.name ? { who: r.name } : {}),
      reason: r.reason ?? undefined,
      lines: lines.length,
      booked: (db.prepare("SELECT COUNT(*) n FROM clinic_bookings WHERE call_id = ? AND kind = 'appointment'").get(r.id) as { n: number }).n,
      tickets: hasTickets ? (db.prepare("SELECT COUNT(*) n FROM clinic_tickets WHERE call_id = ?").get(r.id) as { n: number }).n : 0,
      first: lines.find((l) => l.who === "caller")?.text,
    };
  });
  return { tabs, week: clinicWeek(db, c.slug, now, tickets), customers, calls, inbox: inboxCards(db, c.slug, tickets), voice };
}

const PAGE_CSS = `
main.container{padding-block:40px 80px}
.tag{display:inline-block;font-size:.75rem;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);border:1px solid var(--rule);border-radius:999px;padding:2px 10px}
main h1{margin-top:16px;max-width:none}
.answer{margin-top:16px;font-family:var(--serif);font-size:var(--lead);line-height:1.4;max-width:46ch}
.flow{display:flex;align-items:stretch;gap:8px;margin-top:32px;flex-wrap:wrap}
.flow div{flex:1 1 150px;border:1px solid var(--rule);border-radius:var(--radius);padding:14px 16px;background:var(--paper)}
.flow div b{display:block;font-weight:600}
.flow div span{font-size:.875rem;color:var(--muted)}
.flow i{align-self:center;font-style:normal;color:var(--muted)}
.tabs{display:flex;gap:4px;margin-top:40px;border-bottom:1px solid var(--rule);overflow-x:auto}
.tabs a{padding:10px 14px;text-decoration:none;color:var(--muted);font-size:.9375rem;white-space:nowrap;border-bottom:2px solid transparent}
.tabs a:hover{color:var(--ink);border-bottom-color:var(--ink-2)}
section.ch{padding-top:40px;scroll-margin-top:16px}
section.ch h2{font-size:1.75rem;max-width:none}
section.ch p.holds{margin-top:6px;color:var(--muted);max-width:60ch}
table{width:100%;border-collapse:collapse;margin-top:20px;font-size:.9375rem}
th,td{text-align:left;padding:10px 8px;border-top:1px solid var(--rule);vertical-align:top}
th{font-weight:600;font-size:.8125rem;color:var(--muted);border-top:0}
td.n{font-variant-numeric:tabular-nums}
.nums{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-top:20px}
.nums div{border:1px solid var(--rule);border-radius:var(--radius);padding:14px 16px}
.nums b{display:block;font-family:var(--serif);font-size:2rem;font-weight:450;line-height:1.1;color:var(--ink-2)}
.nums span{font-size:.875rem;color:var(--muted)}
.list{list-style:none;padding:0;margin:16px 0 0}
.list li{padding:10px 0;border-top:1px solid var(--rule)}
.list li span{display:block;font-size:.8125rem;color:var(--muted)}
.brief{margin-top:20px;max-width:440px;border:1px solid var(--rule);border-radius:12px;padding:18px 20px;background:var(--paper-2)}
.brief h3{font-size:1rem}
.brief p.small{margin-top:4px}
.empty{margin-top:16px;color:var(--muted)}
.inbox{list-style:none;padding:0;margin:20px 0 0;display:grid;gap:10px}
.inbox li{border:1px solid var(--rule);border-left:4px solid var(--rule);border-radius:var(--radius);padding:12px 16px;background:var(--paper)}
.inbox li.task{border-left-color:var(--signal)}
.inbox li.settled{border-left-color:#2f7d4f}
.inbox .st{font-size:.75rem;letter-spacing:.06em;text-transform:uppercase;font-weight:600}
.inbox li.task .st{color:var(--signal)}
.inbox li.settled .st{color:#2f7d4f}
.inbox b{display:block;margin-top:4px;font-weight:600}
.inbox p{margin:4px 0 0}
.inbox span.meta{display:block;font-size:.8125rem;color:var(--muted);margin-top:4px}
.inbox li.learn{border-left-color:var(--ink-2)}
.inbox li.learn .st{color:var(--ink-2)}
.inbox form{margin-top:10px;display:grid;gap:8px}
.inbox textarea{width:100%;min-height:3.2em;font:inherit;padding:8px 10px;border:1px solid var(--rule);border-radius:8px;background:var(--paper);color:var(--ink);resize:vertical}
.inbox .acts{display:flex;flex-wrap:wrap;gap:8px}
.inbox button{font:inherit;font-size:.875rem;padding:6px 14px;border-radius:999px;border:1px solid var(--rule);background:var(--paper);color:var(--ink);cursor:pointer}
.inbox button.yes{background:var(--ink);color:var(--paper);border-color:var(--ink)}
.inbox details{margin-top:8px}
.inbox summary{cursor:pointer;font-size:.875rem;color:var(--ink-2)}
.inbox ol.tr{list-style:none;padding:0;margin:8px 0 0;display:grid;gap:4px;font-size:.875rem}
.inbox ol.tr li{border:0;padding:0;background:none}
.inbox ol.tr b{display:inline;margin:0;font-weight:600}
.inbox .proto{font-size:.8125rem;color:var(--muted);margin-top:6px}
.inbox .proto.bad{color:var(--signal)}
.inbox .fit{margin:10px 0 0;padding:8px 10px;border:1px solid #d9d4c7;border-left:3px solid #2f6b4f;font-size:.9rem}
.inbox .fit b{display:block;font-size:.75rem;letter-spacing:.04em;text-transform:uppercase}
.inbox .fit.fit-conflicts{border-left-color:#a3392b}.inbox .fit.fit-conflicts b{color:#a3392b}
.inbox .fit.fit-needs-update{border-left-color:#9a6a12}.inbox .fit.fit-needs-update b{color:#9a6a12}
.inbox ul.checks{list-style:none;padding:0;margin:8px 0 0;font-size:.875rem;display:grid;gap:2px}
.inbox ul.checks li{border:0;padding:0;background:none}
.inbox .fb{margin-top:8px;font-size:.875rem}
.inbox button.mic[aria-pressed="true"]{background:var(--signal);color:var(--paper);border-color:var(--signal)}
:target{outline:2px solid var(--signal);outline-offset:6px;border-radius:4px}
@media (max-width:40rem){.flow i{display:none}.flow div{flex-basis:100%}th:nth-child(3),td:nth-child(3){display:none}}
`;

/** Speak: the browser's own dictation fills the feedback box (no audio leaves the browser for us), marked as said. */
const MIC_JS = `(function(){var R=window.SpeechRecognition||window.webkitSpeechRecognition;if(!R)return;document.querySelectorAll("form[data-testid=feedback-form]").forEach(function(f){var b=f.querySelector("button.mic"),t=f.querySelector("textarea"),v=f.querySelector("input[name=voice]");if(!b||!t)return;b.hidden=false;var r=null;b.addEventListener("click",function(){if(r){r.stop();return}r=new R();r.lang=f.getAttribute("data-lang")||"en";r.interimResults=true;r.continuous=true;var base=t.value?t.value+" ":"";r.onresult=function(e){var s="";for(var i=0;i<e.results.length;i++)s+=e.results[i][0].transcript;t.value=base+s;v.value="1"};r.onend=function(){r=null;b.setAttribute("aria-pressed","false");b.textContent="Speak"};b.setAttribute("aria-pressed","true");b.textContent="Stop";r.start()})})})();`;

/** one clinic's chapters, one page: the answer, the loop drawn in one line, then each chapter of its product file. */
export function chaptersPage(c: Clinic, d: ChaptersData): string {
  const who = c.receptionist ?? c.ours?.name ?? "Your receptionist";
  const proposals = d.proposals ?? [];
  const tasks = d.inbox.filter((x) => x.state === "task").length + proposals.length;
  const w = d.week;
  const b = briefingLines(c, w);
  const answer = `${who} answered ${w.answered} of ${w.calls} call${w.calls === 1 ? "" : "s"} this week, remembered ${w.remembered} returning caller${w.remembered === 1 ? "" : "s"} and could not answer ${w.couldNot.length} question${w.couldNot.length === 1 ? "" : "s"}.`;
  const section: Record<string, () => string> = {
    agent: () => `<table><tbody>
<tr><th scope="row">Receptionist</th><td>${esc(who)}, ${c.lang === "en" ? "English" : c.lang === "ca" ? "Catalan" : "Spanish"}</td></tr>
${
  c.ours
    ? `<tr><th scope="row">Web</th><td>On: the call button on the landing page, open to anyone</td></tr>
<tr><th scope="row">Phone</th><td>Not yet: no number on the line</td></tr>
<tr><th scope="row">WhatsApp</th><td>Not yet: waits on a WhatsApp Business number</td></tr>`
    : `<tr><th scope="row">Phone</th><td>On: every call on the practice's line</td></tr>
<tr><th scope="row">WhatsApp</th><td>Coming</td></tr>`
}
<tr><th scope="row">Email</th><td>Coming</td></tr>
<tr><th scope="row">Remembers callers</th><td>${remembers(c) ? "On" : "Off"}</td></tr>
${(c.objectives ?? []).map((o, i) => `<tr><th scope="row">Objective ${i + 1}</th><td>${esc(o.goal)}${o.target ? `, ${esc(o.target)}` : ""}</td></tr>`).join("\n")}
</tbody></table>`,
    customers: () =>
      d.customers.length
        ? `<table><thead><tr><th>Person</th><th>Calls</th><th>First call</th><th>Next appointment</th></tr></thead><tbody>
${d.customers.map((p) => `<tr data-customer="${esc(p.key)}"><td>${esc(p.name)}</td><td class="n">${p.calls}</td><td>${esc(when(p.firstAt))}</td><td>${esc(p.next ?? "none")}</td></tr>`).join("\n")}
</tbody></table>`
        : `<p class="empty">No one yet. Each caller who gives a name gets one record here.</p>`,
    calls: () =>
      d.calls.length
        ? `<table><thead><tr><th>When</th><th>Who</th><th>First words</th><th>Booked</th></tr></thead><tbody>
${d.calls.map((r) => `<tr><td>${esc(when(r.startedAt))}</td><td>${esc(r.who ?? "not said")}</td><td>${esc(cut(one(r.first ?? ""), 80) || "no words")}</td><td class="n">${r.booked}</td></tr>`).join("\n")}
</tbody></table>`
        : `<p class="empty">No calls yet.</p>`,
    training: () => `<h3 style="margin-top:24px">What the practice taught her</h3>
${
  c.training?.length
    ? `<ul class="list">${c.training.map((t) => `<li>${esc(t.lesson)}<span>${esc(t.from)}${t.at ? `, ${esc(sayDay(t.at))}` : ""}</span></li>`).join("")}</ul>`
    : `<p class="empty">Nothing taught yet beyond the practice's sheet.</p>`
}
<h3 style="margin-top:24px">What she learned from calls</h3>
${
  d.learned?.length
    ? `<ul class="list" data-testid="learned">${d.learned
        .map((l) => {
          const pr = d.proof?.find((x) => x.text === l.text);
          const st = !pr || pr.state === "waiting" ? "Waiting for her next call" : pr.state === "carried" ? `✓ In her instructions on her next call, ${when(pr.callAt!)}${pr.live === "carried" ? ", read back from ElevenLabs" : pr.live === "missing" ? ", but ✗ not yet in ElevenLabs' copy" : ""}${pr.heardOn ? ", and she used it" : ""}` : `✗ Missing from her next call's instructions`;
          return `<li>${esc(l.text)}<span>${esc(l.from || "her Learnings")}, ${esc(sayDay(l.at))}</span><span data-testid="learning-proof">${esc(st)}</span></li>`;
        })
        .join("")}</ul>`
    : `<p class="empty">Nothing yet. What she proposes on a call reaches her only after you approve it in the Inbox.</p>`
}
<p class="small" style="margin-top:12px">Also on her sheet: ${Object.values(c.hours).filter((h) => h.length).length} opening days, ${c.services.length} treatments with prices, ${(c.insurers ?? []).length} schemes, ${(c.notes ?? []).length} notes.</p>
<h3 style="margin-top:28px">How it is measured, last seven days</h3>
<div class="nums">${b.rows
      .slice(0, 4)
      .map(([k, v]) => `<div><b>${esc(v)}</b><span>${esc(k)}</span></div>`)
      .join("")}</div>
<h3 style="margin-top:28px">To teach her next</h3>
${w.couldNot.length ? `<ul class="list">${w.couldNot.map((n) => `<li>${esc(n)}<span>She could not answer it, so the team got a task</span></li>`).join("")}</ul>` : `<p class="empty">Nothing: she answered every question this week.</p>`}`,
  };
  const learnCards = proposals
    .map(
      (p) => `<li class="learn" data-proposal="${esc(p.id)}"${p.source === "feedback" ? ` data-source="feedback"` : ""}><span class="st">${p.source === "feedback" ? "From your feedback" : `${esc(who)} wants to learn this`}</span>
<b>${esc(p.text)}</b><p>${
        p.source === "feedback"
          ? `You gave us feedback on a call, so the learner proposes ${esc(who)} learns this. Do you approve it?`
          : `${p.about === "caller" ? `About a caller${p.who ? `, ${esc(p.who)}` : ""}` : "About the practice"}. She uses it on her next calls only if you approve it.`
      }</p>${fitBox(p.checks)}${p.checks?.some((k) => !k.fit) ? `<ul class="checks" data-testid="learner-checks">${p.checks.filter((k) => !k.fit).map((k) => `<li>${k.ok === true ? "✓" : k.ok === false ? "✗" : "•"} ${esc(k.text)}</li>`).join("")}</ul>` : ""}
<form method="post" action="learnings/${esc(p.id)}"><label class="small" for="t-${esc(p.id)}">Edit before you approve, if needed</label><textarea id="t-${esc(p.id)}" name="text" maxlength="240">${esc(p.text)}</textarea>
<div class="acts"><button class="yes" name="action" value="approve" data-testid="learn-approve">Approve</button><button name="action" value="edit">Save edit</button><button name="action" value="reject" data-testid="learn-reject">Reject</button></div></form>
<span class="meta">${p.source === "feedback" ? "From your feedback" : "From a call"} · ${esc(when(p.at))}</span></li>`,
    )
    .join("\n");
  const protoOf = new Map((d.protocol ?? []).map((p) => [p.call, p.checks]));
  const fbOf = (call: string) => (d.feedback ?? []).filter((f) => f.call === call);
  const youSaid = (f: Feedback) =>
    `<p class="fb" data-feedback="${esc(f.id)}">${f.voice ? "You said" : "You wrote"}: “${esc(cut(f.text, 160))}”${/[.!?…]$/.test(cut(f.text, 160)) ? "" : "."} ${
      f.state === "new" ? "The learner is reading it." : f.state === "skipped" ? `The learner did not propose it: ${esc(f.why ?? "")}` : f.learnedAt ? `${esc(who)} learned it.` : proposals.some((p) => p.id === f.proposal) ? "The learner proposes a learning above, for your yes." : "Decided."
    }</p>`;
  const callCard = (x: InboxCard) => {
    const checks = protoOf.get(x.call) ?? [];
    const kept = checks.filter((k) => k.state === "pass").length;
    const broke = checks.filter((k) => k.state === "fail");
    return `<li class="${x.state}" data-call="${esc(x.call)}"${x.calls.length > 1 ? ` data-calls="${esc(x.calls.join(" "))}"` : ""}><span class="st">${x.state === "task" ? "Needs you" : `Settled by ${esc(who)}`}</span>
<b>${esc(x.asked)}</b>${x.lines.map((l) => `<p>${esc(l)}</p>`).join("")}<span class="meta">${esc(x.who)}${x.calls.length > 1 ? ` · called ${x.calls.length} times` : ""} · ${x.calls.length > 1 ? "last " : ""}${esc(when(x.at))}</span>
${checks.length ? `<p class="proto${broke.length ? " bad" : ""}" data-testid="protocol">${broke.length ? `Protocol: broke ${broke.length}: ${esc(broke.map((k) => k.rule.toLowerCase()).join(", "))}` : `Protocol: kept all ${kept} rules that applied`}</p>` : ""}
${x.transcript?.length ? `<details data-testid="transcript"><summary>Transcript, ${x.transcript.length} lines</summary><ol class="tr">${x.transcript.map((l) => `<li><b>${l.who === "voice" ? esc(who) : "Caller"}:</b> ${esc(l.text)}</li>`).join("")}</ol></details>` : ""}
${fbOf(x.call).map(youSaid).join("")}
<details class="give"><summary>Give feedback</summary><form method="post" action="feedback/${esc(x.call)}" data-testid="feedback-form" data-lang="${c.lang === "en" ? "en-IE" : c.lang === "ca" ? "ca-ES" : "es-ES"}"><label class="small" for="f-${esc(x.call)}">What should ${esc(who)} do next time? Type it or press Speak.</label><textarea id="f-${esc(x.call)}" name="text" maxlength="1000" required></textarea><input type="hidden" name="voice" value="0">
<div class="acts"><button class="yes" data-testid="feedback-send">Give feedback</button><button type="button" class="mic" aria-pressed="false" hidden>Speak</button></div></form></details></li>`;
  };
  const inbox = d.inbox.length || proposals.length
    ? `<ul class="inbox">${learnCards}${d.inbox.map(callCard).join("\n")}</ul>`
    : `<p class="empty">Nothing yet. Every caller who speaks lands here as one card, however often they call.</p>`;
  const tabs = d.tabs.filter((t) => section[t.id]);
  return `<!doctype html>
<html lang="en"><head>${brandHead(`${c.clinic} · chapters`, PAGE_CSS)}</head><body>
${brandNav(c.sales?.company ?? "EpicDesk")}
<main class="container">
<span class="tag">EpicDesk${c.madeUp ? " · demo clinic, made-up calls" : ""}</span>
<h1>${esc(c.clinic)}</h1>
<p class="answer" id="answer">${esc(answer)}</p>
<div class="flow" aria-label="How it works">
<div><b>A call</b><span>She asks the name once</span></div><i>→</i>
<div><b>Customers</b><span>${d.customers.length === 1 ? "1 person" : `${d.customers.length} people`}, each remembered</span></div><i>→</i>
<div><b>Training</b><span>${(c.training ?? []).length} lessons, measured weekly</span></div><i>→</i>
<div><b>Monday briefing</b><span>Her week, to you on WhatsApp</span></div>
</div>
<nav class="tabs" aria-label="Chapters"><a href="#inbox">Inbox</a>${tabs.map((t) => `<a href="#${esc(t.id)}">${esc(t.label)}</a>`).join("")}<a href="#briefing">Briefing</a></nav>
<section class="ch" id="inbox"><h2>Inbox</h2><p class="holds" data-testid="inbox-count">${tasks} need${tasks === 1 ? "s" : ""} you, ${d.inbox.filter((x) => x.state === "settled").length} settled by ${esc(who)}. Every caller is one card, however often they call: green when ${esc(who)} settled it, a task when it needs a person. What she wants to learn waits on your yes.</p>${inbox}</section>
${tabs.map((t) => `<section class="ch" id="${esc(t.id)}"><h2>${esc(t.label)}</h2>${t.holds ? `<p class="holds">${esc(t.holds)}</p>` : ""}${section[t.id]()}</section>`).join("\n")}
<section class="ch" id="briefing"><h2>Monday briefing</h2><p class="holds">Every Monday morning her week reaches you on WhatsApp, as this card.</p>
<div class="brief"><h3>${esc(b.title)}</h3><p class="small">${esc(sayDay(w.from))} to ${esc(sayDay(w.to))}</p>
<table><tbody>${b.rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td class="n">${esc(v)}</td></tr>`).join("")}</tbody></table></div>
</section>
</main>
${brandFoot({ company: c.sales?.company ?? "EpicDesk", contact: c.sales?.contact, legal: c.sales?.legal, note: c.madeUp ? "A demo clinic: its patients and calls are made up or test calls. Only the clinic's owner sees this page." : "Only the clinic's owner sees this page." })}
<script>${MIC_JS}</script>
</body></html>`;
}
