import crypto from "node:crypto";
import type { Hono } from "hono";
import type { DB } from "./db.js";
import type { Clinic } from "./clinicDemo.js";
import type { ClinicDe } from "./clinicForward.js";
import type { MailSender } from "./auth/emailAccess.js";
import { zonedMs } from "./clinicCalendar.js";

/**
 * The appointment invite a front desk sends on the call (the owner's words, 3 Dec 2026: "if I give her my email, she
 * should be able to send the email during the call ... and also I will get a notification on my WhatsApp ... and I'll
 * be able to open it in my calendar somehow").
 *
 *   the clinic server (EU)                                   the main console
 *     send_invite ─▶ clinic_appt_invites: queued    ◀─ every 20 s ── pump: GET staff /clinic-de/appt-invites
 *        (only to an owner's own address, see below)                  │ the email: when, with whom, where, an Add to
 *     /public/clinic/<slug>/appointment/<id>.ics?k=  ◀── its link ────┤   Google Calendar link and a calendar file link
 *        the calendar file, the key made here                         │ the WhatsApp: the same lines (the notifier, the
 *                                                                     │   owner's own number only)
 *                                                  ── POST staff /clinic-de/appt-invites/<id> {state} ──▶ sent | failed
 *
 * Who gets one: only an address on CLINIC_INVITE_OWNERS (the owner's own addresses, set on both servers, never in the
 * repo). A caller's other address is told the practice confirms by message, and nothing is sent: a public line never
 * mails a stranger. The WhatsApp goes with an owner's email, to the owner's own WhatsApp (the notifier sends only there).
 */

export const INVITE_PUMP_MS = 20_000;
export const INVITES_PER_CALL = 3;

/** the owner's own addresses an invite may go to, lowercased; empty: invites are off. */
export const inviteOwners = (env: NodeJS.ProcessEnv = process.env): string[] =>
  (env.CLINIC_INVITE_OWNERS ?? "")
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter((x) => /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(x));

/** an address as said on a call ("sam at example dot com") read as an email, or undefined. */
export function saidEmail(s: string): string | undefined {
  const e = s
    .toLowerCase()
    .replace(/\s+(at|arroba)\s+/g, "@")
    .replace(/\s+(dot|punto)\s+/g, ".")
    .replace(/\s+/g, "")
    .replace(/[.,;]+$/, "");
  return /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(e) ? e : undefined;
}

/** the owner's address: an exact match, or the same mailbox with a +tag. */
export const ownerAddress = (email: string, owners: string[]) => owners.some((o) => o === email || o === email.replace(/\+[^@]*@/, "@"));

export function ensureApptInviteTable(db: DB) {
  db.exec(`CREATE TABLE IF NOT EXISTS clinic_appt_invites (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL,
    call_id TEXT NOT NULL,
    booking_id TEXT NOT NULL,
    email TEXT NOT NULL,
    whatsapp INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL,
    detail TEXT,
    at TEXT NOT NULL,
    done_at TEXT
  )`);
}

export interface PendingInvite {
  id: string;
  slug: string;
  email: string;
  whatsapp: boolean;
  clinic: string;
  receptionist: string;
  address: string;
  lang: string;
  name: string;
  service: string;
  with: string;
  date: string;
  time: string;
  minutes: number;
  tz: string;
  /** the calendar file's path on the clinic's public host (its key made on the clinic server). */
  ics: string;
}

export const inviteKey = (secret: string, id: string) => crypto.createHmac("sha256", secret).update(`appt-invite|${id}`).digest("hex").slice(0, 24);
export function validInviteKey(secret: string, id: string, k: unknown): boolean {
  if (typeof k !== "string" || k.length !== 24) return false;
  const a = Buffer.from(inviteKey(secret, id));
  const b = Buffer.from(k);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const pad = (n: number) => String(n).padStart(2, "0");
const utc = (ms: number) => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}00Z`;
};
const span = (p: Pick<PendingInvite, "date" | "time" | "minutes" | "tz">) => {
  const a = zonedMs(p.date, p.time, p.tz);
  return { a, b: a + p.minutes * 60_000 };
};
const title = (p: Pick<PendingInvite, "service" | "clinic" | "with">) => `${p.service || "Appointment"} at ${p.clinic}${p.with ? ` with ${p.with}` : ""}`;

/** the Add to Google Calendar link: opens a filled event on a phone or laptop, nothing to install. */
export function googleAddLink(p: Pick<PendingInvite, "service" | "clinic" | "with" | "date" | "time" | "minutes" | "tz" | "address" | "receptionist">): string {
  const { a, b } = span(p);
  const q = new URLSearchParams({ action: "TEMPLATE", text: title(p), dates: `${utc(a)}/${utc(b)}`, details: `Booked by ${p.receptionist} on a call.`, location: p.address || p.clinic });
  return `https://calendar.google.com/calendar/render?${q}`;
}

/** the calendar file (Apple, Outlook and every other calendar). */
export function icsOf(p: Pick<PendingInvite, "id" | "service" | "clinic" | "with" | "date" | "time" | "minutes" | "tz" | "address" | "receptionist">, now = Date.now()): string {
  const { a, b } = span(p);
  const esc = (s: string) => s.replace(/[\\;,]/g, (m) => `\\${m}`).replace(/\n/g, "\\n");
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//EpicDesk//Front desk//EN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${p.id}@epicdesk`,
    `DTSTAMP:${utc(now)}`,
    `DTSTART:${utc(a)}`,
    `DTEND:${utc(b)}`,
    `SUMMARY:${esc(title(p))}`,
    `LOCATION:${esc(p.address || p.clinic)}`,
    `DESCRIPTION:${esc(`Booked by ${p.receptionist} on a call.`)}`,
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}

/** the words of the email and of the WhatsApp. */
export function inviteMessage(p: PendingInvite, base: string, now?: number) {
  const when = new Intl.DateTimeFormat("en-GB", { timeZone: p.tz, weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(span(p).a));
  const add = googleAddLink(p);
  const file = `${base.replace(/\/+$/, "")}${p.ics}`;
  const lines = [`${title(p)}, ${when}.`, p.address ? `Where: ${p.address}.` : "", `Add it to Google Calendar: ${add}`, `Or open the calendar file: ${file}`].filter(Boolean);
  const subject = `Your appointment: ${title(p)}, ${when}`;
  const text = [`Hello ${p.name},`, "", ...lines, "", `${p.receptionist}, ${p.clinic}`].join("\n");
  const e = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);
  const html = `<p>Hello ${e(p.name)},</p><p>${e(`${title(p)}, ${when}.`)}</p>${p.address ? `<p>Where: ${e(p.address)}.</p>` : ""}<p><a href="${e(add)}">Add it to Google Calendar</a> · <a href="${e(file)}">Open the calendar file</a></p><p>${e(p.receptionist)}, ${e(p.clinic)}</p>`;
  const whatsapp = [`${p.clinic}: ${title(p)}, ${when}.`, `Add it to your calendar: ${add}`].join("\n");
  void now;
  return { subject, text, html, whatsapp };
}

/** the clinic server's side: what waits to go out, and its outcome written back. */
export function inviteStore(db: DB, clinics: () => Map<string, Clinic>, secret: () => string) {
  ensureApptInviteTable(db);
  return {
    queue(v: { slug: string; call: string; booking: string; email: string; whatsapp: boolean; at: string }): string {
      const id = `ai_${crypto.randomBytes(8).toString("hex")}`;
      db.prepare("INSERT INTO clinic_appt_invites (id, slug, call_id, booking_id, email, whatsapp, state, at) VALUES (?, ?, ?, ?, ?, ?, 'queued', ?)").run(id, v.slug, v.call, v.booking, v.email, v.whatsapp ? 1 : 0, v.at);
      return id;
    },
    perCall: (call: string) => (db.prepare("SELECT COUNT(*) n FROM clinic_appt_invites WHERE call_id = ?").get(call) as { n: number }).n,
    pending(): PendingInvite[] {
      const rows = db
        .prepare("SELECT i.id, i.slug, i.email, i.whatsapp, b.date, b.time, b.data FROM clinic_appt_invites i JOIN clinic_bookings b ON b.id = i.booking_id WHERE i.state = 'queued' ORDER BY i.at LIMIT 20")
        .all() as { id: string; slug: string; email: string; whatsapp: number; date: string; time: string; data: string }[];
      return rows.flatMap((r) => {
        const c = clinics().get(r.slug);
        if (!c) return [];
        const b = JSON.parse(r.data || "{}") as { name?: string; service?: string; calendar?: string; minutes?: number };
        const svc = c.services.find((x) => x.minutes && b.service && x.name.toLowerCase().includes(b.service.toLowerCase()));
        return [
          {
            id: r.id,
            slug: r.slug,
            email: r.email,
            whatsapp: !!r.whatsapp,
            clinic: c.clinic,
            receptionist: c.receptionist ?? "The front desk",
            address: c.address ?? c.city ?? "",
            lang: c.lang ?? "es",
            name: b.name ?? "",
            service: b.service ?? "",
            with: b.calendar ?? "",
            date: r.date,
            time: r.time,
            minutes: b.minutes ?? svc?.minutes ?? 30,
            tz: "Europe/Madrid",
            ics: `/api/public/clinic/${r.slug}/appointment/${r.id}.ics?k=${inviteKey(secret(), r.id)}`,
          },
        ];
      });
    },
    mark(id: string, state: "sent" | "failed", detail: string, at: string) {
      return db.prepare("UPDATE clinic_appt_invites SET state = ?, detail = ?, done_at = ? WHERE id = ? AND state = 'queued'").run(state, detail.slice(0, 300), at, id).changes > 0;
    },
    one(id: string) {
      return db.prepare("SELECT id, slug, email, whatsapp, state, detail FROM clinic_appt_invites WHERE id = ?").get(id) as { id: string; slug: string; email: string; whatsapp: number; state: string; detail: string | null } | undefined;
    },
    ics(slug: string, id: string, k: unknown): string | undefined {
      if (!validInviteKey(secret(), id, k)) return undefined;
      const row = db.prepare("SELECT i.id, i.slug, b.date, b.time, b.data FROM clinic_appt_invites i JOIN clinic_bookings b ON b.id = i.booking_id WHERE i.id = ? AND i.slug = ?").get(id, slug) as
        | { id: string; slug: string; date: string; time: string; data: string }
        | undefined;
      const c = row && clinics().get(slug);
      if (!row || !c) return undefined;
      const b = JSON.parse(row.data || "{}") as { service?: string; calendar?: string; minutes?: number };
      return icsOf({ id, service: b.service ?? "", clinic: c.clinic, with: b.calendar ?? "", date: row.date, time: row.time, minutes: b.minutes ?? 30, tz: "Europe/Madrid", address: c.address ?? c.city ?? "", receptionist: c.receptionist ?? "The front desk" });
    },
  };
}
export type InviteStore = ReturnType<typeof inviteStore>;

/** the clinic server's routes: the staff pair the main console's pump reads and writes, and the public calendar file. */
export function mountApptInvites(api: Hono, store: InviteStore, o: { staff?: boolean } = {}) {
  if (o.staff !== false) {
    api.get("/clinic-de/appt-invites", (c) => c.json({ pending: store.pending() }));
    api.post("/clinic-de/appt-invites/:id", async (c) => {
      const b = (await c.req.json().catch(() => null)) as { state?: string; detail?: string } | null;
      if (!b || (b.state !== "sent" && b.state !== "failed")) return c.json({ error: { code: "validation_error", message: "state: sent or failed" } }, 400);
      return c.json({ ok: store.mark(c.req.param("id") ?? "", b.state, String(b.detail ?? ""), new Date().toISOString()) });
    });
  }
  api.get("/public/clinic/:slug/appointment/:file", (c) => {
    const id = (c.req.param("file") ?? "").replace(/\.ics$/, "");
    const body = store.ics(c.req.param("slug") ?? "", id, c.req.query("k"));
    if (!body) return c.text("not found", 404);
    return c.body(body, 200, { "content-type": "text/calendar; charset=utf-8", "content-disposition": `attachment; filename="appointment.ics"`, "cache-control": "no-store", "referrer-policy": "no-referrer" });
  });
}

/** the main console's side: every 20 s, the invites that wait go out by email and WhatsApp, and their outcome goes back. */
export function inviteSender(o: {
  /** the clinic server, or the store here when the clinic records are kept here. */
  de?: ClinicDe;
  here?: InviteStore;
  send?: MailSender;
  from?: string;
  /** one WhatsApp to the owner (the notifier's urgentAsk: once per key). */
  whatsapp?: (key: string, text: string) => Promise<{ ok: boolean; error?: string } | undefined>;
  base: () => string;
  owners?: () => string[];
  fetch?: typeof fetch;
  now?: () => number;
}) {
  const f = o.fetch ?? fetch;
  const owners = o.owners ?? (() => inviteOwners());
  const list = async (): Promise<PendingInvite[]> => {
    if (o.here) return o.here.pending();
    if (!o.de) return [];
    const r = await f(`${o.de.staff}/api/clinic-de/appt-invites`, { signal: AbortSignal.timeout(8000) });
    return r.ok ? (((await r.json()) as { pending?: PendingInvite[] }).pending ?? []) : [];
  };
  const mark = async (id: string, state: "sent" | "failed", detail: string) => {
    if (o.here) return o.here.mark(id, state, detail, new Date(o.now?.() ?? Date.now()).toISOString());
    if (!o.de) return false;
    const r = await f(`${o.de.staff}/api/clinic-de/appt-invites/${encodeURIComponent(id)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ state, detail }), signal: AbortSignal.timeout(8000) });
    return r.ok;
  };
  const once = async (): Promise<{ id: string; state: string; detail: string }[]> => {
    const out: { id: string; state: string; detail: string }[] = [];
    for (const p of await list()) {
      // the clinic server checked the address; this side checks again before anything leaves
      if (!ownerAddress(p.email, owners())) {
        await mark(p.id, "failed", "not an owner's address");
        out.push({ id: p.id, state: "failed", detail: "not an owner's address" });
        continue;
      }
      const m = inviteMessage(p, o.base(), o.now?.());
      const parts: string[] = [];
      let ok = false;
      if (o.send && o.from) {
        const r = await o.send({ from: `${p.clinic.replace(/[<>"]/g, "")} <${(o.from.match(/<([^>]+)>/)?.[1] ?? o.from).trim()}>`, to: p.email, subject: m.subject, text: m.text, html: m.html }).catch((e) => ({ ok: false as const, message: (e as Error).message }));
        parts.push(r.ok ? `email sent${r.id ? ` ${r.id}` : ""}` : `email failed: ${r.message}`);
        ok ||= r.ok;
      } else parts.push("email: no sender");
      if (p.whatsapp && o.whatsapp) {
        const w = await o.whatsapp(`clinic-appt-invite:${p.id}`, m.whatsapp).catch((e) => ({ ok: false, error: (e as Error).message }));
        parts.push(w?.ok ? "whatsapp sent" : `whatsapp failed: ${w?.error ?? "no answer"}`);
        ok ||= !!w?.ok;
      }
      const detail = parts.join(" · ");
      await mark(p.id, ok ? "sent" : "failed", detail);
      out.push({ id: p.id, state: ok ? "sent" : "failed", detail });
    }
    return out;
  };
  let timer: NodeJS.Timeout | undefined;
  return {
    once,
    start() {
      if (timer || process.env.VITEST) return;
      timer = setInterval(() => void once().catch((e) => console.error("clinic appointment invites:", (e as Error).message)), INVITE_PUMP_MS);
      timer.unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
    },
  };
}
