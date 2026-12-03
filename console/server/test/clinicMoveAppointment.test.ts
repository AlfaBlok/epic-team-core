import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createClinicDemo, CLINIC_TOOLS, loadClinics, mountClinicDemo } from "../src/clinicDemo.js";
import { calendarLive, googleCalendar, hhmm, zonedMs } from "../src/clinicCalendar.js";

// The owner's words (3 Dec 2026: "which tools are available to this lady? ... The calendar seems to be something
// that I need to be able to do"): the front desk books AND moves, in the clinic's Google calendar when it is connected,
// else in its own list.
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "clinics-move-"));
const hours = { lunes: ["09:00-14:00", "16:00-19:00"], martes: ["09:00-14:00", "16:00-19:00"], miércoles: ["09:00-14:00", "16:00-19:00"], jueves: ["09:00-14:00", "16:00-19:00"], viernes: ["09:00-14:00"] };
const services = [{ name: "Intro meeting", price: "free", minutes: 30 }];
fs.writeFileSync(path.join(DIR, "desk-test.json"), JSON.stringify({ slug: "desk-test", clinic: "Desk Test", city: "Testville", lang: "en", madeUp: true, receptionist: "Robin", hours, services }));
// Friday 27 Nov 2026, 11:00 in Madrid
const NOW = Date.parse("2026-11-27T10:00:00Z");

/** an in-memory Google Calendar answering the four calls the receptionist makes, the way Google does. */
function fakeGoogle() {
  const events: { id: string; cal: string; summary: string; start: number; end: number }[] = [];
  let n = 0;
  const at = (x: { dateTime: string; timeZone: string }) => zonedMs(x.dateTime.slice(0, 10), x.dateTime.slice(11, 16), x.timeZone);
  const iso = (ms: number) => new Date(ms).toISOString();
  const http = (async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(String(init.body)) : {};
    const ok = (j: unknown) => new Response(JSON.stringify(j), { status: 200 });
    if (u.pathname.endsWith("/freeBusy")) {
      const a = Date.parse(body.timeMin), b = Date.parse(body.timeMax);
      return ok({ calendars: Object.fromEntries(body.items.map((i: { id: string }) => [i.id, { busy: events.filter((e) => e.cal === i.id && e.start < b && e.end > a).map((e) => ({ start: iso(e.start), end: iso(e.end) })) }])) });
    }
    const m = u.pathname.match(/\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/);
    if (!m) return new Response("{}", { status: 404 });
    const cal = decodeURIComponent(m[1]);
    if (init.method === "POST") {
      const e = { id: `ev${++n}`, cal, summary: body.summary, start: at(body.start), end: at(body.end) };
      events.push(e);
      return ok({ id: e.id, htmlLink: `https://calendar.google.com/event?eid=${e.id}` });
    }
    if (init.method === "PATCH") {
      const e = events.find((x) => x.id === decodeURIComponent(m[2]!) && x.cal === cal);
      if (!e) return new Response("{}", { status: 404 });
      e.start = at(body.start);
      e.end = at(body.end);
      return ok({ id: e.id });
    }
    const q = (u.searchParams.get("q") ?? "").toLowerCase(), a = Date.parse(u.searchParams.get("timeMin")!), b = Date.parse(u.searchParams.get("timeMax")!);
    return ok({ items: events.filter((e) => e.cal === cal && e.start < b && e.end > a && e.summary.toLowerCase().includes(q)).map((e) => ({ id: e.id, summary: e.summary, status: "confirmed", start: { dateTime: iso(e.start) }, end: { dateTime: iso(e.end) } })) });
  }) as typeof fetch;
  return { events, google: googleCalendar(http) };
}

function setup(withCalendar: boolean) {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE voice_settings (key TEXT PRIMARY KEY, value TEXT)");
  const g = fakeGoogle();
  const calendar = calendarLive(() => NOW);
  if (withCalendar) calendar.set("desk-test", { access: "a", exp: NOW + 3_600_000, tz: "Europe/Madrid", calendars: [{ id: "one@example.com", name: "Desk one" }, { id: "two@example.com", name: "Desk two" }] });
  const demo = createClinicDemo({ db, clinics: () => loadClinics(DIR), key: async () => "k", eleven: () => ({ link: async () => ({ agentId: "a", signedUrl: "wss://signed/1" }) }), now: () => NOW, calendar, google: g.google });
  const api = new Hono();
  mountClinicDemo(api, demo);
  const app = new Hono().route("/api", api);
  return { db, app, g };
}
const post = (app: Hono, p: string, b: unknown = {}) => app.request(p, { method: "POST", headers: { "content-type": "application/json", "x-real-ip": "9.9.9.9" }, body: JSON.stringify(b) });
async function call(app: Hono) {
  const s = (await (await post(app, "/api/public/clinic/desk-test/calls")).json()) as { call: string };
  return async (name: string, args: object) => ((await (await post(app, `/api/public/clinic/desk-test/calls/${s.call}/tool`, { name, args })).json()) as { result: string }).result;
}

describe("the front desk's calendar: book and move", () => {
  it("every receptionist holds move_appointment beside book_appointment", () => {
    expect(CLINIC_TOOLS(loadClinics(DIR).get("desk-test")!).map((t) => t.name)).toContain("move_appointment");
  });

  it("without a connected calendar she moves a booking in the clinic's own list and frees the old time", async () => {
    const { app, db } = setup(false);
    const tool = await call(app);
    expect(await tool("book_appointment", { name: "Sam Host", service: "Intro meeting", date: "2026-12-01", time: "16:00" })).toMatch(/^Booked/);
    expect(await tool("move_appointment", { name: "Sam", date: "2026-12-01", new_date: "2026-12-02", new_time: "17:30" })).toMatch(/^Moved: Sam's appointment from .* at 16:00 to .* at 17:30/);
    expect(db.prepare("SELECT date, time FROM clinic_bookings WHERE kind = 'appointment'").all()).toEqual([{ date: "2026-12-02", time: "17:30" }]);
    expect(await tool("move_appointment", { name: "Kim", date: "2026-12-02", new_date: "2026-12-03", new_time: "10:00" })).toMatch(/cannot find an appointment for Kim/);
    expect(await tool("move_appointment", { name: "Sam", date: "2026-12-02" })).toMatch(/missing/);
  });

  it("with Google connected she moves the event she booked, keeping its calendar and length", async () => {
    const { app, g } = setup(true);
    const tool = await call(app);
    expect(await tool("book_appointment", { name: "Sam Host", service: "Intro meeting", date: "2026-12-01", time: "16:00" })).toMatch(/^Booked: .* with Desk one/);
    expect(g.events).toHaveLength(1);
    expect(await tool("move_appointment", { name: "Sam Host", date: "2026-12-01", new_date: "2026-12-01", new_time: "16:30" })).toMatch(/^Moved: .* with Desk one from .* at 16:00 to .* at 16:30/);
    const [e] = g.events;
    expect([e.cal, hhmm(e.start), (e.end - e.start) / 60_000]).toEqual(["one@example.com", "16:30", 30]);
  });

  it("she moves an appointment the clinic put in itself, found by the caller's name, and never onto a busy time", async () => {
    const { app, g, db } = setup(true);
    g.events.push({ id: "own1", cal: "two@example.com", summary: "Intro meeting: Alex Lee", start: zonedMs("2026-12-02", "10:00"), end: zonedMs("2026-12-02", "11:00") });
    g.events.push({ id: "own2", cal: "two@example.com", summary: "Lunch with a supplier", start: zonedMs("2026-12-03", "12:00"), end: zonedMs("2026-12-03", "13:00") });
    const tool = await call(app);
    expect(await tool("move_appointment", { name: "Alex Lee", date: "2026-12-02", new_date: "2026-12-03", new_time: "12:30" })).toMatch(/not free/);
    expect(await tool("move_appointment", { name: "Alex Lee", date: "2026-12-02", new_date: "2026-12-03", new_time: "09:00" })).toMatch(/^Moved: .* with Desk two from .* at 10:00 to .* at 09:00/);
    const own = g.events.find((x) => x.id === "own1")!;
    expect([hhmm(own.start), (own.end - own.start) / 60_000]).toEqual(["09:00", 60]);
    expect(JSON.parse((db.prepare("SELECT data FROM clinic_bookings").get() as { data: string }).data)).toMatchObject({ event: "own1", calendarId: "two@example.com", movedFrom: "2026-12-02 10:00" });
  });
});
