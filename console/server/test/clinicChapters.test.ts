import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { CLINIC_TOOLS, clinicPrompt, createClinicDemo, loadClinics, mountClinicDemo } from "../src/clinicDemo.js";
import { clinicTabs, customerKey } from "../src/clinicChapters.js";

// EpicDesk Clinic's Customers, Training and Monday briefing on the made-up Harbour Dental.
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "clinic-chapters-"));
const base = { clinic: "Harbour Dental", city: "Galway", lang: "en", receptionist: "Aoife", hours: { lunes: ["08:30-13:00"], martes: ["08:30-13:00"], miércoles: ["08:30-13:00"], jueves: ["08:30-13:00"], viernes: ["08:30-13:00"] }, services: [{ name: "Scale and polish", price: "80 euro", minutes: 30 }] };
fs.writeFileSync(path.join(DIR, "harbour-dental-demo.json"), JSON.stringify({ slug: "harbour-dental-demo", madeUp: true, ...base, training: [{ lesson: "Emergencies are booked the same day.", from: "Set-up meeting with the practice manager", at: "2026-11-29" }] }));
fs.writeFileSync(path.join(DIR, "real-clinic.json"), JSON.stringify({ slug: "real-clinic", ...base, clinic: "Real Clinic" }));
// a real practice that remembers only its own calls
fs.writeFileSync(path.join(DIR, "own-memory.json"), JSON.stringify({ slug: "own-memory", ...base, clinic: "Own Memory", receptionist: "Sam", memory: "calls", tryUntil: "2027-12-31" }));
// the company's own front desk (an `ours` clinic), first customer of itself
fs.writeFileSync(path.join(DIR, "our-desk.json"), JSON.stringify({ slug: "our-desk", clinic: "Our Co", city: "Cork", lang: "en", ours: { name: "Sam's agent", person: "Sam" }, hours: { lunes: ["10:00-18:00"] }, services: [{ name: "Front desk", price: "150 euro a month" }], sales: { company: "Our Co", what: "One AI receptionist.", price: "150 euro a month", trialDays: 30, setup: "One call.", followUp: "a call with Sam" } }));
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "clinic-home-"));
fs.mkdirSync(path.join(HOME, "docs", "totems"), { recursive: true });
fs.writeFileSync(path.join(HOME, "docs", "totems", "epic-desk-clinic.json"), JSON.stringify({ wheel: { tabs: [{ id: "table", label: "Key results", kind: "engine" }, { id: "agent", label: "Agent", kind: "data" }, { id: "customers", label: "Customers", kind: "data", holds: "One record per person." }, { id: "calls", label: "Calls", kind: "data" }, { id: "training", label: "Training", kind: "data" }] } }));
let now = Date.parse("2026-11-27T10:00:00Z"); // Friday

function setup() {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE voice_settings (key TEXT PRIMARY KEY, value TEXT)");
  const demo = createClinicDemo({ db, clinics: () => loadClinics(DIR), key: async () => "k", eleven: () => ({ link: async () => ({ agentId: "a", signedUrl: "wss://signed/1" }) }), now: () => now, home: () => HOME });
  const api = new Hono();
  mountClinicDemo(api, demo, {});
  return { db, demo, app: new Hono().route("/api", api) };
}

describe("EpicDesk Clinic chapters", () => {
  it("a demo clinic remembers callers and is taught; a real one keeps no customers", () => {
    const c = loadClinics(DIR);
    const demo = c.get("harbour-dental-demo")!;
    expect(CLINIC_TOOLS(demo).map((t) => t.name)).toContain("find_customer");
    expect(clinicPrompt(demo)).toMatch(/# Callers you know \(Customers\)/);
    expect(clinicPrompt(demo)).toMatch(/What the practice taught you[^\n]*\n- Emergencies are booked the same day\./);
    expect(CLINIC_TOOLS(c.get("real-clinic")!).map((t) => t.name)).not.toContain("find_customer");
    expect(clinicPrompt(c.get("real-clinic")!)).not.toMatch(/Callers you know/);
  });
  it("one key per person, however the name is said", () => {
    expect(customerKey("Mary Dale.")).toBe(customerKey(" mary  dale"));
    expect(customerKey("Siobhán Ó Briain")).toBe("siobhan o briain");
  });
  // the owner, vn_9fe9b8c4: "I can say I'm Mrs. Dobfire ... we don't update any records"): a call never makes,
  // fills or counts on a customer record; it only points at one the practice already keeps
  const keep = (db: Database.Database, name: string) =>
    db.prepare("INSERT INTO clinic_customers (slug, key, name, first_at, last_at, calls) VALUES ('harbour-dental-demo', ?, ?, '2026-11-01T09:00:00Z', '2026-11-01T09:00:00Z', 0)").run(customerKey(name), name);
  const customers = (db: Database.Database) => db.prepare("SELECT key, name, first_at, last_at, calls FROM clinic_customers WHERE slug = 'harbour-dental-demo' ORDER BY key").all();
  it("a caller's name makes no record: find_customer and a booking leave Customers as the practice keeps it", async () => {
    const { db, demo } = setup();
    now = Date.parse("2026-11-27T10:00:00Z");
    const a = await demo.start("harbour-dental-demo", "10.0.0.1");
    expect((await demo.tool("harbour-dental-demo", a.call, "find_customer", { name: "Mary Dale" })).result).toMatch(/^New caller: Mary Dale is not in Customers.*Nothing is added to Customers/);
    const slot = (await demo.tool("harbour-dental-demo", a.call, "free_slots", { day: "Tuesday" })).result.match(/free at (\d\d:\d\d)/)![1];
    await demo.tool("harbour-dental-demo", a.call, "book_appointment", { name: "Tom Burke", service: "Scale and polish", date: "2026-12-01", time: slot });
    expect(customers(db)).toEqual([]);
    expect((db.prepare("SELECT customer FROM clinic_calls WHERE id = ?").get(a.call) as { customer: string | null }).customer).toBeNull();
  });
  it("a caller naming a kept customer points the call at it and changes nothing on it", async () => {
    const { db, demo } = setup();
    keep(db, "Mary Dale");
    const was = customers(db);
    now = Date.parse("2026-11-27T10:00:00Z");
    const a = await demo.start("harbour-dental-demo", "10.0.0.1");
    expect((await demo.tool("harbour-dental-demo", a.call, "find_customer", { name: "Mary Dale" })).result).toMatch(/^New caller/);
    const slot = (await demo.tool("harbour-dental-demo", a.call, "free_slots", { day: "Tuesday" })).result.match(/free at (\d\d:\d\d)/)![1];
    await demo.tool("harbour-dental-demo", a.call, "book_appointment", { name: "Mary Dale", service: "Scale and polish", date: "2026-12-01", time: slot });
    demo.end("harbour-dental-demo", a.call, { transcript: [{ who: "voice", text: "Hello" }, { who: "caller", text: "Hi, I'd like a scale and polish please" }] });
    now += 3_600_000;
    const b = await demo.start("harbour-dental-demo", "10.0.0.2");
    const r = (await demo.tool("harbour-dental-demo", b.call, "find_customer", { name: "mary dale" })).result;
    expect(r).toMatch(/^Known caller: mary dale\. You have spoken before/);
    expect(r).toContain(`Scale and polish on Tuesday 1 December at ${slot}`);
    expect(customers(db)).toEqual(was);
    expect((db.prepare("SELECT customer FROM clinic_calls WHERE id = ?").get(b.call) as { customer: string }).customer).toBe("mary dale");
  });
  it("the chapters page draws the product file's chapters and the Monday briefing; the briefing counts the week", async () => {
    const { db, demo, app } = setup();
    keep(db, "Mary Dale");
    now = Date.parse("2026-11-27T10:00:00Z");
    const a = await demo.start("harbour-dental-demo", "10.0.0.4");
    await demo.tool("harbour-dental-demo", a.call, "find_customer", { name: "Mary Dale" });
    demo.end("harbour-dental-demo", a.call, { transcript: [{ who: "voice", text: "Hello" }, { who: "caller", text: "Hi it's Mary" }] });
    now += 3_600_000;
    const b = await demo.start("harbour-dental-demo", "10.0.0.5");
    await demo.tool("harbour-dental-demo", b.call, "find_customer", { name: "Mary Dale" });
    demo.end("harbour-dental-demo", b.call, { transcript: [{ who: "voice", text: "Hello again Mary" }, { who: "caller", text: "Hi it's Mary again" }] });
    const br = (await (await app.request("/api/clinic-demo/briefing/harbour-dental-demo")).json()) as any;
    expect(br.week).toMatchObject({ calls: 2, answered: 2, remembered: 1, rememberedNames: ["Mary Dale"], customers: 1 });
    expect(br.caption).toMatch(/^Harbour Dental: Aoife's week \(demo clinic, made-up calls\)\nCalls answered: 2 of 2/);
    expect(br.link).toBe("/api/clinic-demo/chapters/harbour-dental-demo#briefing");
    const h = await (await app.request("/api/clinic-demo/chapters/harbour-dental-demo")).text();
    for (const id of ["agent", "customers", "calls", "training", "briefing"]) expect(h).toContain(`id="${id}"`);
    expect(h).not.toContain('id="table"');
    expect(h).toContain("One record per person.");
    expect(h).toContain("Aoife answered 2 of 2 calls this week, remembered 1 returning caller");
    expect(h).toContain("Emergencies are booked the same day.");
    expect(h).toContain('data-customer="mary dale"');
  });
  // the owner's note ("it recognizes your customers and has a memory of the calls it had with it") and his
  // 1 Dec words ("we don't update any records"): a practice with memory "calls" recalls a caller from her own calls only
  it("a practice that remembers its calls knows a returning caller from her own earlier call, and keeps no record", async () => {
    const { db, demo, app } = setup();
    const c = loadClinics(DIR).get("own-memory")!;
    expect(CLINIC_TOOLS(c).find((t) => t.name === "find_customer")?.description).toMatch(/your own earlier calls/);
    expect(clinicPrompt(c)).toMatch(/# Callers you know/);
    expect(await (await app.request("/api/public/clinic/own-memory")).text()).toContain('["find_customer","free_slots"');
    now = Date.parse("2026-11-27T10:00:00Z");
    const a = await demo.start("own-memory", "10.0.0.7");
    expect((await demo.tool("own-memory", a.call, "find_customer", { name: "Robin Check" })).result).toMatch(/^New caller: you have no earlier call with Robin Check.*Nothing is added to the practice's records/);
    demo.end("own-memory", a.call, { transcript: [{ who: "voice", text: "Hello" }, { who: "caller", text: "I would like an intro meeting about a voice agent" }] });
    now += 3_600_000;
    const b = await demo.start("own-memory", "10.0.0.8");
    const r = (await demo.tool("own-memory", b.call, "find_customer", { name: "robin check." })).result;
    expect(r).toMatch(/^Known caller: robin check\.? You have spoken before/);
    expect(r).toContain('they said: "I would like an intro meeting about a voice agent"');
    expect(db.prepare("SELECT COUNT(*) n FROM clinic_customers WHERE slug = 'own-memory'").get()).toEqual({ n: 0 });
    expect((db.prepare("SELECT customer, caller FROM clinic_calls WHERE id = ?").get(b.call) as object)).toEqual({ customer: null, caller: "robin check" });
    // another name is still new, and another practice never sees her calls
    const d = await demo.start("own-memory", "10.0.0.9");
    expect((await demo.tool("own-memory", d.call, "find_customer", { name: "Someone Else" })).result).toMatch(/^New caller/);
  });
  it("the demo's call page hands find_customer to the call, a real clinic's page does not", async () => {
    const { app } = setup();
    expect(await (await app.request("/api/public/clinic/harbour-dental-demo")).text()).toContain('["find_customer","free_slots"');
    expect(await (await app.request("/api/public/clinic/real-clinic")).text()).not.toContain("find_customer");
  });
  it("the front desk's inbox: a call-back asked for is a task, an answered question is settled, a silent press is no card", async () => {
    const { demo, app } = setup();
    now = Date.parse("2026-12-02T10:00:00Z");
    const a = await demo.start("our-desk", "10.0.0.6");
    demo.end("our-desk", a.call, { transcript: [{ who: "voice", text: "Hi" }, { who: "caller", text: "How much is it for a small practice?" }] });
    now += 60_000;
    const b = await demo.start("our-desk", "10.0.0.7");
    await demo.tool("our-desk", b.call, "book_follow_up", { name: "Mary Dale", clinic: "Dale Physio", contact: "mary@example.com", when: "Thursday morning", needs: "after-hours calls" });
    demo.end("our-desk", b.call, { transcript: [{ who: "voice", text: "Hi" }, { who: "caller", text: "Can Sam call me?" }] });
    now += 60_000;
    const c = await demo.start("our-desk", "10.0.0.8");
    demo.end("our-desk", c.call, { transcript: [{ who: "voice", text: "Hi" }] });
    const h = await (await app.request("/api/clinic-demo/chapters/our-desk")).text();
    expect(h).toContain('id="inbox"');
    expect(h).toContain("1 needs you, 1 settled by Sam&#39;s agent.");
    expect(h).toContain(`<li class="task" data-call="${b.call}">`);
    expect(h).toContain("Call Mary Dale back, Thursday morning on mary@example.com: after-hours calls");
    expect(h).toContain(`<li class="settled" data-call="${a.call}">`);
    expect(h).toContain("How much is it for a small practice?");
    expect(h).not.toContain(`data-call="${c.call}"`);
    expect(h).toContain("Not yet: waits on a WhatsApp Business number");
  });
  it("one caller three times is one card saying three calls (E948-S244, his note e-25438b)", async () => {
    const { demo, app } = setup();
    now = Date.parse("2026-12-03T09:00:00Z");
    const ids: string[] = [];
    for (const [i, words] of ["Is Thursday free?", "Me again, about Thursday", "Last try: can Sam call me?"].entries()) {
      const x = await demo.start("our-desk", `10.0.1.${i}`);
      ids.push(x.call);
      if (i === 1) await demo.tool("our-desk", x.call, "book_follow_up", { name: "Ann Parker", clinic: "Parker Physio", contact: "ann@example.com", when: "Friday", needs: "a quote" });
      else await demo.tool("our-desk", x.call, "book_follow_up", { name: "ann parker.", clinic: "Parker Physio", contact: "ann@example.com", when: "any day", needs: "a quote" });
      demo.end("our-desk", x.call, { transcript: [{ who: "caller", text: words }] });
      now += 60_000;
    }
    const other = await demo.start("our-desk", "10.0.1.9");
    demo.end("our-desk", other.call, { transcript: [{ who: "caller", text: "What are your hours?" }] });
    const h = await (await app.request("/api/clinic-demo/chapters/our-desk")).text();
    const cards = h.match(/<li class="(task|settled)" data-call=/g) ?? [];
    expect(cards.length).toBe(2); // Ann Parker's three calls, and the nameless caller
    expect(h).toContain(`data-call="${ids[2]}" data-calls="${[...ids].reverse().join(" ")}"`);
    expect(h).toContain("called 3 times");
    expect(h).toContain("Call Ann Parker back, Friday on ann@example.com: a quote");
    expect(h).toContain("Call ann parker. back, any day on ann@example.com: a quote");
    expect(h).toContain("1 needs you, 1 settled");
    expect(h).toContain("Every caller is one card, however often they call");
  });
  it("chapters fall back to the deck's four without a product file", () => {
    expect(clinicTabs(undefined).map((t) => t.label)).toEqual(["Agent", "Customers", "Calls", "Training"]);
  });
});
