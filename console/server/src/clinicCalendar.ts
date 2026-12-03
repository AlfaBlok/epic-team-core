import crypto from "node:crypto";
import type { Context, Hono } from "hono";
import type { DB } from "./db.js";
import type { Clinic } from "./clinicDemo.js";
import type { ClinicDe } from "./clinicForward.js";
import { clinicOfWorkspace, mayRead } from "./clinicWorkspace.js";
import { currentAuth } from "./auth/identity.js";

/**
 * A clinic's own Google calendars behind its receptionist (the owner's words, 3 Dec 2026, note e-25438b: "She needs to
 * be able to manage five calendars, six calendars ... We can make a phone call and see the calendars appear and move").
 *
 *   the clinic's workspace (cloud.epicteam.app)                         the clinic server (EU, clinicServer.ts)
 *     /api/tenants/<ws>/clinic/calendar   page: Connect, pick ≤ 6       free_slots  ─ busy times of the picked calendars
 *        │ Connect ─▶ Google's Allow (the console's own Google client)  book_appointment ─ an event in the first calendar
 *        │                                                              move_appointment ─ that event, or one the clinic put in
 *        │                                                                                  under the caller's name, to a new free time
 *        │ ◀─ refresh token, sealed here (AES-GCM), never shown            free at that time, named in the answer
 *        └─ every 20 min: a fresh one-hour access token + the picks ──▶ held in memory there only
 *
 * The long-lived grant never leaves this console; the clinic server holds only an access token that dies within the
 * hour, so a booking (a patient's name) goes from the EU server straight to Google. Without a clinic server (a dev copy,
 * tests) the same hand-over goes to this process. A clinic with no calendar keeps its own bookings as before.
 */

export const CALENDAR_SCOPES = ["https://www.googleapis.com/auth/calendar.readonly", "https://www.googleapis.com/auth/calendar.events"];
/** asked for too, never required (the owner's demo: a booking with one of two people): lets the console make one calendar per person
 * of the clinic in the connected account, so a booking with one of two people shows in that person's own calendar. */
export const CREATE_SCOPE = "https://www.googleapis.com/auth/calendar.app.created";
export const CALENDAR_ASK_SCOPES = [...CALENDAR_SCOPES, CREATE_SCOPE];
/** the one-time Allow that switches the Calendar API on in the console's own Google project, given straight back. */
export const ENABLE_SCOPES = ["https://www.googleapis.com/auth/service.management"];
export const CALENDAR_API = "calendar-json.googleapis.com";
/** Google's answer when the Calendar API is off in the client's project. */
export const apiOff = (m: string) => /api_off/.test(m);
/** the most calendars one receptionist reads (his words: "five calendars, six calendars"). */
export const CALENDARS_MAX = 6;
/** how often the access token is handed over again (it lives an hour). */
export const PUSH_EVERY_MS = 20 * 60_000;
export const CLINIC_TZ = "Europe/Madrid";

export interface CalendarPick {
  id: string;
  name: string;
}
export interface CalendarLive {
  access: string;
  /** epoch ms the access token stops working */
  exp: number;
  calendars: CalendarPick[];
  tz: string;
}
export type Busy = { start: number; end: number }[];

const API = "https://www.googleapis.com/calendar/v3";

/** the Google Calendar calls the receptionist needs: list, busy, insert (book), find and move. */
export function googleCalendar(http: typeof fetch = fetch) {
  const get = async (access: string, url: string, init: RequestInit = {}) => {
    const r = await http(url, { ...init, headers: { authorization: `Bearer ${access}`, "content-type": "application/json", ...(init.headers ?? {}) }, signal: AbortSignal.timeout(8000) });
    const text = await r.text().catch(() => "");
    let j: any = {};
    try {
      j = JSON.parse(text);
    } catch {}
    if (r.status === 403 && /accessNotConfigured|SERVICE_DISABLED|has not been used in project|is disabled/.test(text)) throw new Error("google calendar 403 api_off");
    if (!r.ok) throw new Error(`google calendar ${r.status}${j?.error?.status ? ` ${j.error.status}` : ""}`);
    return j;
  };
  return {
    /** the calendars this login can write to (its own and the ones shared with it to edit). */
    async list(access: string): Promise<(CalendarPick & { primary: boolean; role: string })[]> {
      const j = await get(access, `${API}/users/me/calendarList?minAccessRole=writer&maxResults=50`);
      return ((j.items ?? []) as any[]).map((x) => ({ id: String(x.id), name: String(x.summaryOverride ?? x.summary ?? x.id), primary: !!x.primary, role: String(x.accessRole ?? "") }));
    },
    /** a new calendar in this login, owned by it (needs CREATE_SCOPE): one per person of the clinic. */
    async create(access: string, summary: string, tz: string): Promise<CalendarPick> {
      const j = await get(access, `${API}/calendars`, { method: "POST", body: JSON.stringify({ summary, timeZone: tz }) });
      return { id: String(j.id), name: String(j.summary ?? summary) };
    },
    /** busy times per calendar between two moments. */
    async busy(access: string, ids: string[], from: number, to: number): Promise<Map<string, Busy>> {
      const j = await get(access, `${API}/freeBusy`, { method: "POST", body: JSON.stringify({ timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(), items: ids.map((id) => ({ id })) }) });
      const out = new Map<string, Busy>();
      for (const id of ids) {
        const cal = j.calendars?.[id];
        if (cal?.errors?.length) throw new Error(`google calendar busy: ${cal.errors[0]?.reason ?? "error"}`);
        out.set(id, ((cal?.busy ?? []) as { start: string; end: string }[]).map((b) => ({ start: Date.parse(b.start), end: Date.parse(b.end) })));
      }
      return out;
    },
    /** one appointment in one calendar, in the clinic's own time zone. */
    async insert(access: string, id: string, e: { summary: string; description: string; date: string; time: string; minutes: number; tz: string }): Promise<{ id: string; link?: string }> {
      const end = new Date(Date.parse(`${e.date}T${e.time}:00Z`) + e.minutes * 60_000).toISOString().slice(0, 16);
      const j = await get(access, `${API}/calendars/${encodeURIComponent(id)}/events`, {
        method: "POST",
        body: JSON.stringify({ summary: e.summary, description: e.description, start: { dateTime: `${e.date}T${e.time}:00`, timeZone: e.tz }, end: { dateTime: `${end}:00`, timeZone: e.tz } }),
      });
      return { id: String(j.id), ...(j.htmlLink ? { link: String(j.htmlLink) } : {}) };
    },
    /** the appointments in one calendar between two moments whose text holds a name (one the practice put in itself can be
     * moved too, not only one the receptionist booked). */
    async find(access: string, id: string, q: string, from: number, to: number): Promise<{ id: string; summary: string; start: number; end: number }[]> {
      const qs = new URLSearchParams({ q, timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(), singleEvents: "true", orderBy: "startTime", maxResults: "10" });
      const j = await get(access, `${API}/calendars/${encodeURIComponent(id)}/events?${qs}`);
      return ((j.items ?? []) as any[])
        .filter((x) => x.status !== "cancelled" && x.start?.dateTime)
        .map((x) => ({ id: String(x.id), summary: String(x.summary ?? ""), start: Date.parse(x.start.dateTime), end: Date.parse(x.end?.dateTime ?? x.start.dateTime) }));
    },
    /** one appointment moved to a new time in the same calendar, keeping its length (the owner's words: "book and move"). */
    async move(access: string, id: string, event: string, e: { date: string; time: string; minutes: number; tz: string }): Promise<{ id: string; link?: string }> {
      const end = new Date(Date.parse(`${e.date}T${e.time}:00Z`) + e.minutes * 60_000).toISOString().slice(0, 16);
      const j = await get(access, `${API}/calendars/${encodeURIComponent(id)}/events/${encodeURIComponent(event)}`, {
        method: "PATCH",
        body: JSON.stringify({ start: { dateTime: `${e.date}T${e.time}:00`, timeZone: e.tz }, end: { dateTime: `${end}:00`, timeZone: e.tz } }),
      });
      return { id: String(j.id), ...(j.htmlLink ? { link: String(j.htmlLink) } : {}) };
    },
  };
}

/** epoch ms of a wall-clock time in a time zone (date YYYY-MM-DD, hm HH:MM). */
export function zonedMs(date: string, hm: string, tz = CLINIC_TZ): number {
  const guess = Date.parse(`${date}T${hm}:00Z`);
  const off = (ms: number) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - ms;
  };
  const first = guess - off(guess);
  return guess - off(first);
}

/** the wall-clock HH:MM of a moment in a time zone. */
export function hhmm(ms: number, tz = CLINIC_TZ): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: tz, hourCycle: "h23", hour: "2-digit", minute: "2-digit" }).format(new Date(ms));
}

/** the calendars free for a slot of `minutes` at hm on date, in pick order. */
export function freeCalendars(picks: CalendarPick[], busy: Map<string, Busy>, date: string, hm: string, minutes: number, tz = CLINIC_TZ): CalendarPick[] {
  const a = zonedMs(date, hm, tz);
  const b = a + minutes * 60_000;
  return picks.filter((p) => !(busy.get(p.id) ?? []).some((x) => x.start < b && x.end > a));
}

/** the clinic server's side: the hand-over, held in memory only. */
export function calendarLive(now: () => number = Date.now) {
  const held = new Map<string, CalendarLive>();
  return {
    set(slug: string, v: CalendarLive | null) {
      if (!v) held.delete(slug);
      else held.set(slug, v);
    },
    /** the clinic's calendars while the token has a minute left, else undefined (then bookings stay in the clinic's own list). */
    get(slug: string): CalendarLive | undefined {
      const v = held.get(slug);
      return v && v.exp - 60_000 > now() && v.calendars.length ? v : undefined;
    },
    /** names only, for the workspace page. */
    state(slug: string) {
      const v = held.get(slug);
      return v ? { calendars: v.calendars.map((c) => c.name), until: new Date(v.exp).toISOString() } : null;
    },
  };
}
export type CalendarLiveStore = ReturnType<typeof calendarLive>;

/** the clinic server's staff route the main console hands the token to (clinicServer.ts mounts it). */
export function mountCalendarHandover(api: Hono, live: CalendarLiveStore) {
  api.post("/clinic-de/calendar", async (c) => {
    const b = (await c.req.json().catch(() => null)) as { slug?: string; live?: CalendarLive | null } | null;
    if (!b || typeof b.slug !== "string" || !/^[a-z0-9-]{2,41}$/.test(b.slug)) return c.json({ error: { code: "validation_error", message: "slug and live" } }, 400);
    const v = b.live;
    if (v && (typeof v.access !== "string" || typeof v.exp !== "number" || !Array.isArray(v.calendars))) return c.json({ error: { code: "validation_error", message: "live: access, exp, calendars" } }, 400);
    live.set(b.slug, v ? { access: v.access, exp: v.exp, tz: typeof v.tz === "string" ? v.tz : CLINIC_TZ, calendars: v.calendars.slice(0, CALENDARS_MAX).map((x) => ({ id: String(x.id), name: String(x.name).slice(0, 60) })) } : null);
    return c.json({ ok: true });
  });
  api.get("/clinic-de/calendar/:slug", (c) => c.json({ held: live.state(c.req.param("slug") ?? "") }));
}

// ---------- the main console's side ----------

export interface GoogleGrant {
  access: string;
  refresh?: string;
  scopes: string[];
  email: string;
  /** what the start passed through (the workspace id) */
  data: string;
  host: string;
}

export interface ClinicCalendarDeps {
  db: DB;
  clinics: () => Map<string, Clinic>;
  /** the hop to Google's Allow for this workspace (auth/oauth.ts googleGrant), or undefined when Google sign-in is off here. */
  hop?: (c: Context, kind: "clinic-calendar" | "clinic-calendar-enable", data: string) => Promise<Response>;
  /** switch the Calendar API on in the console's own Google project with a service.management access token. */
  enableApi?: (access: string) => Promise<boolean>;
  /** a fresh access token from a refresh token, on the console's own Google client. */
  refresh: (refresh: string) => Promise<{ access: string; exp: number }>;
  /** give a grant back to Google (disconnect, a refused Allow). */
  revoke?: (token: string) => Promise<void>;
  /** seals the refresh token at rest (a key only this console holds). */
  sealKey: () => Promise<Buffer>;
  de?: ClinicDe;
  /** the in-process store when there is no clinic server. */
  here?: CalendarLiveStore;
  fetch?: typeof fetch;
  google?: ReturnType<typeof googleCalendar>;
  now?: () => number;
}

/** a browser asking for a page with nobody signed in (auth on): it is sent to sign in rather than told 404. */
export function signedOutBrowser(c: Context): boolean {
  const a = currentAuth();
  return !!a && a.mode !== "off" && a.identity.kind === "none" && (c.req.header("accept") ?? "").includes("text/html");
}

export function seal(key: Buffer, text: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), body].map((b) => b.toString("base64url")).join(".");
}
export function unseal(key: Buffer, sealed: string): string {
  const [iv, tag, body] = sealed.split(".").map((s) => Buffer.from(s, "base64url"));
  const d = crypto.createDecipheriv("aes-256-gcm", key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(body), d.final()]).toString("utf8");
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

export function createClinicCalendar(d: ClinicCalendarDeps) {
  const { db } = d;
  const now = d.now ?? Date.now;
  const f = d.fetch ?? fetch;
  const g = d.google ?? googleCalendar(f);
  db.exec(`CREATE TABLE IF NOT EXISTS clinic_calendar_grants (
    tenant TEXT PRIMARY KEY,
    slug TEXT NOT NULL,
    account TEXT NOT NULL,
    refresh_sealed TEXT NOT NULL,
    calendars TEXT NOT NULL DEFAULT '[]',
    at TEXT NOT NULL,
    pushed_at TEXT,
    push_error TEXT
  )`);
  type Row = { tenant: string; slug: string; account: string; refresh_sealed: string; calendars: string; at: string; pushed_at: string | null; push_error: string | null };
  const row = (tenant: string) => db.prepare("SELECT * FROM clinic_calendar_grants WHERE tenant = ?").get(tenant) as Row | undefined;
  const picks = (r: Row): CalendarPick[] => JSON.parse(r.calendars) as CalendarPick[];
  const access = async (r: Row) => d.refresh(unseal(await d.sealKey(), r.refresh_sealed));

  /** hand the clinic its token and picks (or nothing, on a disconnect). */
  const handOver = async (slug: string, live: CalendarLive | null) => {
    if (!d.de) {
      d.here?.set(slug, live);
      return;
    }
    const r = await f(`${d.de.staff}/api/clinic-de/calendar`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug, live }), signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`clinic server ${r.status}`);
  };
  const push = async (tenant: string): Promise<string | undefined> => {
    const r = row(tenant);
    if (!r) return "not connected";
    const p = picks(r);
    try {
      if (!p.length) await handOver(r.slug, null);
      else {
        const t = await access(r);
        await handOver(r.slug, { access: t.access, exp: t.exp, calendars: p, tz: CLINIC_TZ });
      }
      db.prepare("UPDATE clinic_calendar_grants SET pushed_at = ?, push_error = NULL WHERE tenant = ?").run(new Date(now()).toISOString(), tenant);
      return undefined;
    } catch (e) {
      const m = (e as Error).message.slice(0, 160);
      db.prepare("UPDATE clinic_calendar_grants SET push_error = ? WHERE tenant = ?").run(m, tenant);
      console.error(`clinic calendar ${tenant}: ${m}`);
      return m;
    }
  };
  const pushAll = async () => {
    for (const r of db.prepare("SELECT tenant FROM clinic_calendar_grants").all() as { tenant: string }[]) await push(r.tenant);
  };

  /** the first picks: a clinic of two or more people gets one calendar each in this login (made once, found again by
   * name), so a call books with the person asked for and it shows in that person's calendar; else the login's own
   * calendar. Either way a call can book at once; he changes the picks on the page. */
  const firstPicks = async (tenant: string, cl: Clinic, accessToken: string, mayCreate: boolean) => {
    try {
      const list = await g.list(accessToken);
      const people = (cl.dentists ?? []).map((x) => x.trim()).filter(Boolean).slice(0, CALENDARS_MAX);
      let chosen: CalendarPick[] = [];
      if (people.length > 1 && mayCreate && g.create) {
        try {
          for (const p of people) {
            const title = `${p} · ${cl.clinic}`;
            const have = list.find((x) => x.name === title);
            chosen.push({ id: have ? have.id : (await g.create(accessToken, title, CLINIC_TZ)).id, name: p });
          }
        } catch (e) {
          console.error(`clinic calendar ${tenant} make calendars: ${(e as Error).message}`);
          chosen = [];
        }
      }
      if (!chosen.length) {
        const own = list.find((x) => x.primary);
        if (own) chosen = [{ id: own.id, name: cl.dentists?.[0] ?? own.name }];
      }
      if (chosen.length) db.prepare("UPDATE clinic_calendar_grants SET calendars = ? WHERE tenant = ?").run(JSON.stringify(chosen), tenant);
    } catch (e) {
      console.error(`clinic calendar ${tenant} first picks: ${(e as Error).message}`);
    }
  };

  /** Google's answer for a workspace's Allow (auth/oauth.ts calls it from its callback). */
  const finish = async (c: Context, gr: GoogleGrant): Promise<Response> => {
    const tenant = gr.data;
    const back = `/api/tenants/${encodeURIComponent(tenant)}/clinic/calendar`;
    const cl = clinicOfWorkspace(d.clinics(), tenant);
    const page = (title: string, line: string, status: 200 | 400 | 409 = 200) => c.html(shell(title, `<p>${esc(line)}</p><p><a class="btn" href="${esc(back)}">Back to the calendars</a></p>`), status);
    if (!cl) return page("This workspace has no clinic", "Nothing was stored.", 400);
    const missing = CALENDAR_SCOPES.filter((s) => !gr.scopes.includes(s));
    if (missing.length || !gr.refresh) {
      await d.revoke?.(gr.refresh ?? gr.access).catch(() => undefined);
      return page("Tick every box", "Google's screen has a box for seeing and for adding events. Press Connect again, tick both, then Allow.", 400);
    }
    const at = new Date(now()).toISOString();
    db.prepare(
      "INSERT INTO clinic_calendar_grants (tenant, slug, account, refresh_sealed, calendars, at) VALUES (?, ?, ?, ?, '[]', ?) ON CONFLICT(tenant) DO UPDATE SET slug = excluded.slug, account = excluded.account, refresh_sealed = excluded.refresh_sealed, at = excluded.at",
    ).run(tenant, cl.slug, gr.email, seal(await d.sealKey(), gr.refresh), at);
    if (!picks(row(tenant)!).length) await firstPicks(tenant, cl, gr.access, gr.scopes.includes(CREATE_SCOPE));
    await push(tenant);
    console.log(`clinic calendar ${tenant}: connected (names only)`);
    return c.redirect(`${back}?connected=1`, 302);
  };

  const afterEnable = async (tenant: string) => {
    const r = row(tenant);
    const cl = clinicOfWorkspace(d.clinics(), tenant);
    if (r && cl && !picks(r).length) {
      try {
        await firstPicks(tenant, cl, (await access(r)).access, true);
      } catch (e) {
        console.error(`clinic calendar ${tenant} after switch-on: ${(e as Error).message}`);
      }
    }
    await push(tenant);
  };

  /** the switch-on Allow's answer: the Calendar API on in our Google project, that permission given straight back. */
  const finishEnable = async (c: Context, gr: GoogleGrant): Promise<Response> => {
    const back = `/api/tenants/${encodeURIComponent(gr.data)}/clinic/calendar`;
    const ok = d.enableApi ? await d.enableApi(gr.access).catch(() => false) : false;
    await d.revoke?.(gr.access).catch(() => undefined);
    console.log(`clinic calendar ${gr.data}: calendar api switch-on ${ok ? "ok" : "refused"}`);
    if (!ok) return c.html(shell("Google refused", `<p>That Google login cannot change the team's Google app. Press the button again and pick the Google login that owns it.</p><p><a class="btn" href="${esc(back)}">Back to the calendars</a></p>`), 409);
    // Google takes a minute to spread a switch-on: then make the first picks the Connect could not (the API was off),
    // and hand the token over again
    setTimeout(() => void afterEnable(gr.data), 70_000).unref?.();
    return c.redirect(`${back}?enabled=1`, 302);
  };

  const shell = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>${esc(title)}</title>
<style>:root{--paper:#f6f3ec;--ink:#1c1b19;--muted:#6b675f;--line:#d9d3c7;--green:#1f5c45}
@media (prefers-color-scheme:dark){:root{--paper:#171614;--ink:#ece8df;--muted:#a19c92;--line:#36332e;--green:#5fb38f}}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:640px;margin:0 auto;padding:28px 16px 48px}h1{font-size:26px;line-height:1.2;margin:0 0 6px;font-weight:600}
.lead{border:1px solid var(--line);padding:14px 16px;margin:16px 0}.muted{color:var(--muted)}
.btn{display:inline-block;background:var(--green);color:#fff;border:0;padding:11px 18px;font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
.ghost{background:none;color:var(--ink);border:1px solid var(--line)}
ul.cals{list-style:none;padding:0;margin:12px 0}ul.cals li{border-top:1px solid var(--line);padding:10px 0;display:flex;gap:10px;align-items:center;flex-wrap:wrap}
ul.cals input[type=text]{flex:1 1 160px;min-width:0;padding:6px 8px;border:1px solid var(--line);background:transparent;color:var(--ink);font:inherit}
.flow{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:14px 0}.flow span{border:1px solid var(--line);padding:6px 10px;font-size:14px}.flow b{color:var(--muted);font-weight:400}
</style></head><body><main>${body}</main></body></html>`;

  /** the workspace's calendar page: who is connected, the calendars to pick, the Connect button. */
  const view = async (tenant: string, cl: Clinic, note?: string) => {
    const r = row(tenant);
    const who = cl.receptionist ?? "Your receptionist";
    const flow = `<div class="flow" aria-label="how it works"><span>A caller asks for a time</span><b>→</b><span>${esc(who)} reads the picked calendars</span><b>→</b><span>books into the first one free</span></div>`;
    const head = `<h1>${esc(cl.clinic)}: calendars</h1>`;
    if (!r)
      return shell(`${cl.clinic} calendars`, `${head}<div class="lead"><b>Not connected yet.</b> ${esc(who)} keeps bookings in her own list until a Google calendar is connected.</div>${flow}
<p>Press Connect and sign in with the Google account that holds your calendars. You can then pick up to ${CALENDARS_MAX} calendars: yours and your team's.</p>
<p><a class="btn" href="/api/tenants/${esc(encodeURIComponent(tenant))}/clinic/calendar/start">Connect Google Calendar</a></p>
<p class="muted">An employee's calendar shows here once it is shared with that Google account with "Make changes to events".</p>`);
    let list: (CalendarPick & { primary: boolean })[] = [];
    let err = "";
    try {
      list = await g.list((await access(r)).access);
    } catch (e) {
      err = (e as Error).message;
    }
    const chosen = picks(r);
    const named = new Map(chosen.map((p) => [p.id, p.name]));
    const all = [...list, ...chosen.filter((p) => !list.some((x) => x.id === p.id)).map((p) => ({ ...p, primary: false }))];
    const items = all
      .map((x, i) => `<li><label><input type="checkbox" name="pick" value="${esc(x.id)}" ${named.has(x.id) ? "checked" : ""}> ${esc(x.name)}${x.primary ? ' <span class="muted">(own)</span>' : ""}</label><input type="text" name="name_${i}" data-id="${esc(x.id)}" value="${esc(named.get(x.id) ?? x.name)}" aria-label="name ${esc(who)} says for this calendar"></li>`)
      .join("");
    const pushed = r.push_error ? `<p class="muted">Last hand-over to ${esc(who)} failed (${esc(r.push_error)}); it tries again every 20 minutes.</p>` : r.pushed_at ? `<p class="muted">${esc(who)} has the calendars since ${esc(r.pushed_at.slice(0, 16).replace("T", " "))} UTC.</p>` : "";
    return shell(
      `${cl.clinic} calendars`,
      `${head}<div class="lead"><b>${chosen.length ? `${esc(who)} books into ${chosen.length} calendar${chosen.length === 1 ? "" : "s"}.` : "Connected. Pick the calendars below."}</b> Connected as ${esc(r.account)}.</div>${flow}${note ? `<p><b>${esc(note)}</b></p>` : ""}
${err && apiOff(err) ? `<div class="lead"><b>Google Calendar is switched off in the team's Google app.</b> Press the button and tap Allow once: the team switches it on, then gives that permission straight back. Wait a minute, then reload this page.</div><p><a class="btn" href="/api/tenants/${esc(encodeURIComponent(tenant))}/clinic/calendar/start?enable=1">Switch Google Calendar on</a></p>` : err ? `<p>Google did not list the calendars (${esc(err)}). Press Connect again.</p>` : ""}
<form method="post" action="/api/tenants/${esc(encodeURIComponent(tenant))}/clinic/calendar/pick" id="f"><p class="muted">Tick up to ${CALENDARS_MAX}. The name is how ${esc(who)} says whose calendar it is.</p><ul class="cals">${items}</ul>
<input type="hidden" name="json" id="json"><button class="btn" type="submit">Save calendars</button></form>
${pushed}
<p><a class="btn ghost" href="/api/tenants/${esc(encodeURIComponent(tenant))}/clinic/calendar/start">Connect another Google account</a></p>
<form method="post" action="/api/tenants/${esc(encodeURIComponent(tenant))}/clinic/calendar/disconnect"><button class="btn ghost" type="submit">Disconnect</button></form>
<script>document.getElementById('f').addEventListener('submit',function(){var o=[];document.querySelectorAll('ul.cals li').forEach(function(li){var b=li.querySelector('input[type=checkbox]'),t=li.querySelector('input[type=text]');if(b.checked)o.push({id:b.value,name:t.value});});document.getElementById('json').value=JSON.stringify(o);});</script>`,
    );
  };

  const notHere = { error: { code: "not_found", message: "This workspace has no clinic." } };
  const mount = (api: Hono) => {
    /** a signed-out browser goes to sign in and comes back here, as the console's pages do. */
    const signIn = (c: Context) => (signedOutBrowser(c) ? c.redirect(`/login?next=${encodeURIComponent(new URL(c.req.url).pathname)}`, 302) : undefined);
    const gate = (c: Context) => {
      const tenant = c.req.param("id") ?? "";
      if (!mayRead(tenant)) return undefined;
      const cl = clinicOfWorkspace(d.clinics(), tenant);
      return cl ? { tenant, cl } : undefined;
    };
    api.get("/tenants/:id/clinic/calendar", async (c) => {
      const w = gate(c);
      if (!w) return signIn(c) ?? c.json(notHere, 404);
      c.header("cache-control", "no-store");
      c.header("referrer-policy", "no-referrer");
      if (!(c.req.header("accept") ?? "").includes("text/html")) {
        const r = row(w.tenant);
        return c.json({ connected: !!r, ...(r ? { account: r.account, calendars: picks(r).map((p) => p.name), pushedAt: r.pushed_at, pushError: r.push_error } : {}), max: CALENDARS_MAX });
      }
      return c.html(await view(w.tenant, w.cl, c.req.query("connected") ? "Connected." : c.req.query("saved") ? "Saved." : c.req.query("enabled") ? "Google Calendar is switched on. Give it a minute, then reload." : undefined));
    });
    api.get("/tenants/:id/clinic/calendar/start", async (c) => {
      const w = gate(c);
      if (!w) return c.json(notHere, 404);
      if (!d.hop) return c.html(shell("Not on this address", "<p>Google sign-in is not set up on this address. Open the workspace on cloud.epicteam.app.</p>"), 400);
      return d.hop(c, c.req.query("enable") ? "clinic-calendar-enable" : "clinic-calendar", w.tenant);
    });
    api.post("/tenants/:id/clinic/calendar/pick", async (c) => {
      const w = gate(c);
      if (!w) return c.json(notHere, 404);
      const r = row(w.tenant);
      if (!r) return c.json({ error: { code: "not_connected", message: "Connect Google Calendar first." } }, 409);
      const ct = c.req.header("content-type") ?? "";
      let raw: unknown;
      if (ct.includes("json")) raw = ((await c.req.json().catch(() => ({}))) as { calendars?: unknown }).calendars;
      else raw = JSON.parse(String((await c.req.parseBody().catch(() => ({})) as Record<string, unknown>).json ?? "[]") || "[]");
      if (!Array.isArray(raw)) return c.json({ error: { code: "validation_error", message: "calendars: a list of {id, name}" } }, 400);
      const list = raw
        .map((x: any) => ({ id: String(x?.id ?? "").slice(0, 300), name: String(x?.name ?? "").replace(/\s+/g, " ").trim().slice(0, 60) }))
        .filter((x) => x.id)
        .map((x) => ({ ...x, name: x.name || "Calendar" }));
      if (list.length > CALENDARS_MAX) return c.json({ error: { code: "too_many", message: `At most ${CALENDARS_MAX} calendars.` } }, 400);
      db.prepare("UPDATE clinic_calendar_grants SET calendars = ? WHERE tenant = ?").run(JSON.stringify(list), w.tenant);
      const err = await push(w.tenant);
      if (ct.includes("json")) return c.json({ ok: !err, calendars: list.map((x) => x.name), ...(err ? { pushError: err } : {}) });
      return c.redirect(`/api/tenants/${encodeURIComponent(w.tenant)}/clinic/calendar?saved=1`, 303);
    });
    api.post("/tenants/:id/clinic/calendar/disconnect", async (c) => {
      const w = gate(c);
      if (!w) return c.json(notHere, 404);
      const r = row(w.tenant);
      if (r) {
        await handOver(r.slug, null).catch(() => undefined);
        await d.revoke?.(unseal(await d.sealKey(), r.refresh_sealed)).catch(() => undefined);
        db.prepare("DELETE FROM clinic_calendar_grants WHERE tenant = ?").run(w.tenant);
      }
      if ((c.req.header("content-type") ?? "").includes("json")) return c.json({ ok: true });
      return c.redirect(`/api/tenants/${encodeURIComponent(w.tenant)}/clinic/calendar`, 303);
    });
  };

  return { finish, finishEnable, afterEnable, mount, push, pushAll, start: () => (process.env.VITEST ? undefined : setInterval(() => void pushAll(), PUSH_EVERY_MS).unref?.()) };
}
