import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { CLINIC_TOOLS, createClinicDemo, loadClinics, mountClinicDemo } from "../src/clinicDemo.js";
import { clinicAgentSpec, specBody, specHash } from "../src/voiceAgentMaker.js";
import { toolsDiffer, webhookTool } from "../src/voice/elevenAgent.js";

// Her tools run on our server, so a call on a phone number, with no
// browser, can still book, look up callers and write to the inbox; one key per clinic.
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "clinics-hook-"));
const hours = { lunes: ["09:00-14:00", "16:00-19:00"], martes: ["09:00-14:00", "16:00-19:00"], miércoles: ["09:00-14:00", "16:00-19:00"], jueves: ["09:00-14:00", "16:00-19:00"], viernes: ["09:00-14:00"] };
const services = [{ name: "Intro meeting", price: "free", minutes: 30 }];
fs.writeFileSync(path.join(DIR, "desk-test.json"), JSON.stringify({ slug: "desk-test", clinic: "Desk Test", city: "Testville", lang: "en", madeUp: true, memory: "calls", receptionist: "Sam", hours, services }));
fs.writeFileSync(path.join(DIR, "other-desk.json"), JSON.stringify({ slug: "other-desk", clinic: "Other Desk", city: "Testville", lang: "en", madeUp: true, receptionist: "Robin", hours, services }));
const NOW = Date.parse("2026-11-27T10:00:00Z");
const BASE = "https://clinic.example.test";

function setup(conversation?: (id: string) => Promise<any>) {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE voice_settings (key TEXT PRIMARY KEY, value TEXT)");
  const tickets: string[] = [];
  const followUp = { file: (_c: unknown, _id: string, t: { need: string }) => (tickets.push(t.need), { result: "The practice gets back to you within one working day." }), traceUrl: () => "/t", tickets: () => [] } as any;
  const demo = createClinicDemo({ db, clinics: () => loadClinics(DIR), key: async () => "k", eleven: () => ({ link: async () => ({ agentId: "a", signedUrl: "wss://signed/1" }) }), now: () => NOW, hookBase: () => BASE, followUp, ...(conversation ? { conversation } : {}) });
  const api = new Hono();
  mountClinicDemo(api, demo);
  return { db, demo, tickets, app: new Hono().route("/api", api) };
}
const post = (app: Hono, p: string, b: unknown, h: Record<string, string> = {}) => app.request(p, { method: "POST", headers: { "content-type": "application/json", "x-real-ip": "34.1.1.1", ...h }, body: JSON.stringify(b) });

describe("her tools run on the server", () => {
  it("each receptionist tool is a webhook to its own clinic's hook, signed with that clinic's key", () => {
    const { demo } = setup();
    const c = loadClinics(DIR).get("desk-test")!;
    const hook = demo.toolHook("desk-test")!;
    const body = specBody(clinicAgentSpec(c, "reception", undefined, () => hook)) as any;
    const tools = body.conversation_config.agent.prompt.tools as any[];
    const own = tools.filter((t) => t.type !== "system");
    expect(own.map((t) => t.name).sort()).toEqual(CLINIC_TOOLS(c).map((t) => t.name).sort());
    for (const t of own) {
      expect(t.type).toBe("webhook");
      expect(t.api_schema.url).toBe(`${BASE}/api/public/clinic/desk-test/hook/${t.name}`);
      expect(t.api_schema.request_headers["x-clinic-hook"]).toBe(hook.key);
      expect(t.api_schema.request_body_schema.properties.conversation_id.dynamic_variable).toBe("system__conversation_id");
      expect(t.api_schema.request_body_schema.properties.caller.dynamic_variable).toBe("system__caller_id");
    }
    expect(demo.toolHook("other-desk")!.key).not.toBe(hook.key);
    // the set-up call and boss mode keep their page tools; no public address keeps them all on the page
    expect(clinicAgentSpec(c, "setup", undefined, () => hook).hook).toBeUndefined();
    expect(demo.toolHook("desk-test", "boss")).toBeUndefined();
  });

  it("a moved tool is a changed tool: the account is sent the tools once, then left alone", () => {
    const hook = { url: (t: string) => `${BASE}/h/${t}`, key: "k1", role: "reception" };
    const def = { name: "free_slots", description: "d", parameters: { properties: { day: { type: "string" } }, required: ["day"] } };
    const want = [webhookTool(def, hook)];
    expect(toolsDiffer({ conversation_config: { agent: { prompt: { tools: [{ name: "free_slots", type: "client" }] } } } }, want)).toBe(true);
    expect(toolsDiffer({ conversation_config: { agent: { prompt: { tools: [webhookTool(def, { ...hook, key: "k2" })] } } } }, want)).toBe(true);
    expect(toolsDiffer({ conversation_config: { agent: { prompt: { tools: want } } } }, want)).toBe(false);
    const c = loadClinics(DIR).get("desk-test")!;
    expect(specHash(clinicAgentSpec(c))).not.toBe(specHash(clinicAgentSpec(c, "reception", undefined, () => hook)));
  });

  it("a phone call with no page books, looks a caller up and writes to the inbox, each step on one call", async () => {
    const { app, demo, db, tickets } = setup();
    const key = demo.toolHook("desk-test")!.key;
    const step = async (tool: string, args: object) => {
      const r = await post(app, `/api/public/clinic/desk-test/hook/${tool}`, { ...args, conversation_id: "conv_phone_1", caller: "+31 6 1234 5678", role: "reception" }, { "x-clinic-hook": key });
      expect(r.status).toBe(200);
      return ((await r.json()) as { result: string }).result;
    };
    expect(await step("find_customer", { name: "Robin Test" })).toMatch(/new|first|not/i);
    const free = await step("free_slots", { day: "2026-11-30" });
    expect(free).toMatch(/free at/);
    const hm = free.match(/free at (\d\d:\d\d)/)![1];
    expect(await step("book_appointment", { name: "Robin Test", service: "Intro meeting", date: "2026-11-30", time: hm })).toMatch(/^Booked/);
    expect(await step("file_ticket", { need: "TEST: call back about parking", who: "patient" })).toMatch(/Noted/);
    expect(tickets).toEqual(["TEST: call back about parking"]);
    const calls = db.prepare("SELECT id, via, conv, visitor, tools FROM clinic_calls").all() as any[];
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ via: "phone", conv: "conv_phone_1", tools: 4 });
    expect(calls[0].visitor).not.toContain("5678");
    expect((db.prepare("SELECT COUNT(*) n FROM clinic_bookings WHERE call_id = ?").get(calls[0].id) as any).n).toBe(1);
  });

  it("another clinic's key, no key or no conversation is refused", async () => {
    const { app, demo } = setup();
    const other = demo.toolHook("other-desk")!.key;
    const b = { day: "2026-11-30", conversation_id: "conv_x_123", role: "reception" };
    expect((await post(app, "/api/public/clinic/desk-test/hook/free_slots", b, { "x-clinic-hook": other })).status).toBe(403);
    expect((await post(app, "/api/public/clinic/desk-test/hook/free_slots", b)).status).toBe(403);
    expect((await post(app, "/api/public/clinic/desk-test/hook/free_slots", { day: "x" }, { "x-clinic-hook": demo.toolHook("desk-test")!.key })).status).toBe(400);
  });

  it("a web call's steps land on the call its page opened", async () => {
    const { app, demo, db } = setup();
    const s = (await (await post(app, "/api/public/clinic/desk-test/calls", {})).json()) as { call: string };
    expect((await post(app, `/api/public/clinic/desk-test/calls/${s.call}/conversation`, { conversation: "conv_web_1" })).status).toBe(200);
    const r = await post(app, "/api/public/clinic/desk-test/hook/free_slots", { day: "2026-11-30", conversation_id: "conv_web_1", caller: "", role: "reception" }, { "x-clinic-hook": demo.toolHook("desk-test")!.key });
    expect(((await r.json()) as { result: string }).result).toMatch(/free at/);
    expect(db.prepare("SELECT id, via, tools FROM clinic_calls").all()).toEqual([{ id: s.call, via: "web", tools: 1 }]);
  });

  it("a phone call is closed with the text ElevenLabs kept, once it is over", async () => {
    const conv = { status: "done", transcript: [{ role: "agent", message: "Hello, Sam here." }, { role: "user", message: "I'd like Monday." }] };
    const { app, demo, db } = setup(async () => conv);
    await post(app, "/api/public/clinic/desk-test/hook/free_slots", { day: "2026-11-30", conversation_id: "conv_phone_2", caller: "+3161", role: "reception" }, { "x-clinic-hook": demo.toolHook("desk-test")!.key });
    expect(await demo.readBackPhone()).toBe(1);
    const r = db.prepare("SELECT reason, transcript FROM clinic_calls").get() as any;
    expect(r.reason).toBe("phone");
    expect(JSON.parse(r.transcript)).toEqual([{ who: "voice", text: "Hello, Sam here." }, { who: "caller", text: "I'd like Monday." }]);
    expect(await demo.readBackPhone()).toBe(0);
  });

  // four web calls opened and were never closed (the tab killed, the end lost): the read-back closes them too
  it("a web call its page never closed is read back once past its life: ElevenLabs' record, or failed when it never connected", async () => {
    const conv = { status: "done", transcript: [{ role: "agent", message: "Hello, Sam here." }, { role: "user", message: "Bye." }] };
    const { app, demo, db } = setup(async () => conv);
    const open = async () => ((await (await post(app, "/api/public/clinic/desk-test/calls", {})).json()) as { call: string }).call;
    const named = await open();
    expect((await post(app, `/api/public/clinic/desk-test/calls/${named}/conversation`, { conversation: "conv_web_9" })).status).toBe(200);
    const silent = await open();
    const fresh = await open();
    // still within a call's life: left alone
    expect(await demo.readBackPhone()).toBe(0);
    const old = new Date(NOW - 20 * 60_000).toISOString();
    db.prepare("UPDATE clinic_calls SET started_at = ? WHERE id IN (?, ?)").run(old, named, silent);
    expect(await demo.readBackPhone()).toBe(2);
    const row = (id: string) => db.prepare("SELECT ended_at, reason, transcript FROM clinic_calls WHERE id = ?").get(id) as any;
    expect(row(named).reason).toBe("read_back");
    expect(JSON.parse(row(named).transcript)).toEqual([{ who: "voice", text: "Hello, Sam here." }, { who: "caller", text: "Bye." }]);
    expect(row(silent)).toMatchObject({ reason: "failed: never connected", transcript: "[]" });
    expect(row(fresh).ended_at).toBeNull();
    expect(await demo.readBackPhone()).toBe(0);
  });
});
