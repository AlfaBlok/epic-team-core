import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { agentSpoke, inboundPhone, phoneMissed, receptionAgents } from "../src/clinicPhoneMissed.js";

// A phone call that never reaches the receptionist has no store record; ElevenLabs' list counts it.
const NOW = Date.parse("2026-12-07T08:00:00Z");
const t = (h: number) => Math.floor(NOW / 1000) - h * 3600;
function db() {
  const d = new Database(":memory:");
  d.exec("CREATE TABLE voice_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE clinic_calls (id TEXT, conv TEXT, via TEXT, started_at TEXT)");
  const set = d.prepare("INSERT INTO voice_settings VALUES (?, ?)");
  for (const [k, v] of [["desk-one", "ag_a"], ["boss_desk-one", "ag_boss"], ["setup_x", "ag_s"], ["sales_desk-one", "ag_sales"], ["test-proof", "ag_t"], ["desk-two", "ag_s2"]])
    set.run(`eleven_clinic_${k}_agent_id`, v);
  set.run("clinic_trace_secret", "x");
  d.prepare("INSERT INTO clinic_calls VALUES ('cc_1', 'conv_known', 'phone', '2026-12-07T07:00:00Z')").run();
  return d;
}
const phone = (spoke: boolean, direction = "inbound") => ({ metadata: { phone_call: { direction } }, transcript: spoke ? [{ role: "agent", message: "Hola, clínica" }] : [{ role: "user", message: "¿Hola?" }] });
const convs: Record<string, any> = {
  conv_silent: phone(false),
  conv_spoke: phone(true),
  conv_web: { metadata: {}, transcript: [] },
  conv_out: phone(false, "outbound"),
  conv_known: phone(false),
};
const list: Record<string, any[]> = {
  ag_a: [
    { conversation_id: "conv_silent", start_time_unix_secs: t(5), message_count: 1, status: "done" },
    { conversation_id: "conv_spoke", start_time_unix_secs: t(6), message_count: 2, status: "done" },
    { conversation_id: "conv_web", start_time_unix_secs: t(7), message_count: 0, status: "done" },
    { conversation_id: "conv_out", start_time_unix_secs: t(8), message_count: 0, status: "done" },
    { conversation_id: "conv_known", start_time_unix_secs: t(9), message_count: 0, status: "done" },
    { conversation_id: "conv_long", start_time_unix_secs: t(10), message_count: 12, status: "done" },
    { conversation_id: "conv_old", start_time_unix_secs: t(24 * 8), message_count: 0, status: "done" },
  ],
  ag_s2: [],
};
const asked: string[] = [];
const fake = async (u: string, i: RequestInit) => {
  asked.push(u);
  expect((i.headers as any)["xi-api-key"]).toBe("k");
  const url = new URL(u);
  const id = url.pathname.split("/").pop()!;
  if (id === "phone-numbers") return { ok: true, json: async () => [{ phone_number_id: "pn_1", assigned_agent: { agent_id: "ag_a" } }, { phone_number_id: "pn_2", assigned_agent: null }] };
  if (id === "conversations") return { ok: true, json: async () => ({ conversations: list[url.searchParams.get("agent_id")!] ?? [], has_more: false }) };
  return { ok: !!convs[id], json: async () => convs[id] };
};

describe("calls missed counts phone calls too ", () => {
  it("reads only the receptionist agents, never boss, setup, sales or our test clinics", () => {
    expect(receptionAgents(db()).map((a) => a.slug).sort()).toEqual(["desk-one", "desk-two"]);
  });
  it("an inbound phone call with no word from her is missed; web, outbound, long and stored calls are not", async () => {
    asked.length = 0;
    const r = await phoneMissed({ db: db(), key: async () => "k", now: () => NOW, fetch: fake });
    expect(r).toEqual({ days: 7, agents: 2, clinics: { "desk-one": 1 }, errors: 0, listed: 6, read: 4, sources: { unknown: 4 }, numbers: { "desk-one": 1 }, numbersAll: 2 });
    expect(asked.some((u) => u.includes("conv_long") || u.includes("conv_old"))).toBe(false);
    expect(asked.some((u) => u.includes("conv_known"))).toBe(false);
    expect(asked.filter((u) => u.includes("agent_id=ag_a"))[0]).toContain(`call_start_after_unix=${t(24 * 7)}`);
  });
  it("only counts leave: no number, no words, no conversation id", async () => {
    const r = await phoneMissed({ db: db(), key: async () => "k", now: () => NOW, fetch: fake });
    expect(JSON.stringify(r)).not.toMatch(/conv_|Hola|inbound/);
  });
  it("no key is an error, never a zero", async () => {
    await expect(phoneMissed({ db: db(), key: async () => undefined, fetch: fake })).rejects.toThrow(/key/);
  });
  it("agentSpoke and inboundPhone read ElevenLabs' record", () => {
    expect(agentSpoke(phone(true))).toBe(true);
    expect(agentSpoke({ transcript: [{ role: "agent", message: " " }] })).toBe(false);
    expect(inboundPhone(phone(false))).toBe(true);
    expect(inboundPhone({ metadata: {} })).toBe(false);
    expect(inboundPhone({ metadata: { phone_call: null, conversation_initiation_source: "react_sdk" } })).toBe(false);
    expect(inboundPhone({ metadata: { phone_call: null, conversation_initiation_source: "twilio" } })).toBe(true);
  });
});
