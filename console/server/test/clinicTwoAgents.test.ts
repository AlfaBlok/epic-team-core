import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { clinicAgentBody, clinicPrompt, createClinicDemo, loadClinics, mountClinicDemo, salesGreeting, salesPromptEn } from "../src/clinicDemo.js";

// His note e-20cfc5 (1 Dec): the clinic demo is two agents, the clinic's receptionist to try for 30 seconds and our
// sales rep to explain the offer, each its own voice, handing the call to each other.
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "clinics-pair-"));
const FILE = {
  slug: "two-test-clinic",
  clinic: "Two Test Clinic",
  city: "Barcelona",
  lang: "en",
  receptionist: "Clara",
  voiceId: "voice-clara",
  rep: { name: "Conor", voiceId: "voice-conor" },
  brand: { color: "#000000", logo: "https://example.com/logo.png" },
  hours: { lunes: ["09:00-17:00"] },
  services: [{ name: "Check-up", price: "60 euro" }],
  sales: { company: "EpicDesk Clinic", what: "An AI receptionist.", price: "150 euro a month per clinic", trialDays: 14, setup: "One call.", followUp: "a short call with Sam" },
  trial: { from: "https://two.example.com/", read: "2026-12-01", days: 14 },
};
fs.writeFileSync(path.join(DIR, "two-test-clinic.json"), JSON.stringify(FILE));
const NET = { "cf-connecting-ip": "203.0.113.9" };

function setup() {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE voice_settings (key TEXT PRIMARY KEY, value TEXT)");
  const made: string[] = [];
  const demo = createClinicDemo({
    db,
    clinics: () => loadClinics(DIR),
    key: async () => "k",
    eleven: (c: any) => ({ link: async () => ({ agentId: "a", signedUrl: "wss://signed/1" }), warm: async () => void made.push(c.voiceId) }) as any,
    now: () => Date.parse("2026-12-01T10:00:00Z"),
  });
  const api = new Hono();
  mountClinicDemo(api, demo);
  return { demo, app: new Hono().route("/api", api), made };
}

describe("the clinic demo as two agents", () => {
  const c = loadClinics(DIR).get("two-test-clinic")!;
  it("the clinic file keeps its rep and its colours", () => {
    expect(c.rep).toEqual({ name: "Conor", voiceId: "voice-conor" });
    expect(c.brand?.color).toBe("#000000");
  });
  it("the receptionist offers 30 seconds of trying before she hands over, and never explains the offer", () => {
    const p = clinicPrompt(c);
    expect(p).toContain("test me, even for thirty seconds");
    expect(p).toContain("transfer_to_agent");
    expect(p).toContain("You never explain the offer yourself");
    expect(p).toContain("I know you're the boss here");
  });
  it("the rep explains the offer, every channel, never claims a certification or EU data, and never asks about health", () => {
    const p = salesPromptEn(c);
    expect(p).toContain("You are Conor, the sales rep of EpicDesk Clinic");
    expect(p).toMatch(/WhatsApp voice and the web/);
    expect(p).toContain("Never claim a certification");
    expect(p).toContain("Never say data stays in the EU");
    expect(p).not.toContain("Never say no audio is kept");
    expect(p).toContain("never ask anyone about symptoms");
    expect(salesGreeting(c)).toBe("Hi, Conor here, from EpicDesk Clinic. What would you like to know?");
  });
  it("each agent carries a transfer to the other, in its own voice", () => {
    const body = clinicAgentBody({ voiceId: "voice-conor", lang: "en" }, 360, undefined, [{ agent_id: "agent-clara", condition: "back" }])("p", "hi", [], "Sales rep", [], "en") as any;
    const t = body.conversation_config.agent.prompt.tools.find((x: any) => x.name === "transfer_to_agent");
    expect(t.params.transfers[0]).toMatchObject({ agent_id: "agent-clara", enable_transferred_agent_first_message: true });
    expect(t.description).not.toMatch(/goodbye/i);
    expect(body.conversation_config.tts.voice_id).toBe("voice-conor");
    const plain = clinicAgentBody({ lang: "en" })("p", "hi", [], "x", [], "en") as any;
    expect(plain.conversation_config.agent.prompt.tools.some((x: any) => x.name === "transfer_to_agent")).toBe(false);
  });
  it("a call starts the rep's agent first, in his voice, then the receptionist's", async () => {
    const { demo, app, made } = setup();
    const r = await app.request(demo.trialLink("two-test-clinic"), { headers: NET });
    expect(r.status).toBe(200);
    await demo.start("two-test-clinic", "203.0.113.9", undefined, "reception", new URL(demo.trialLink("two-test-clinic"), "http://x").searchParams.get("k")!);
    expect(made[0]).toBe("voice-conor");
  });
  it("its page shows both agents in one frame, the talk in a pane, every channel, its colours, and what is kept", async () => {
    const { demo, app } = setup();
    const html = await (await app.request(demo.trialLink("two-test-clinic"), { headers: NET })).text();
    for (const id of ["call-frame", "agent-receptionist", "agent-rep", "ask-rep", "channels", "clinic-bar"]) expect(html).toContain(`data-testid="${id}"`);
    expect(html).toContain('class="pane"');
    expect(html).toContain("--brand:#000000");
    expect(html).toContain("example.com/logo.png");
    expect(html).toContain("WhatsApp voice");
    expect(html).toContain("Calls are never recorded: no audio is kept, only the text of the call.");
    expect(html).toContain("transfer_to_agent");
    expect(html).toContain('"note_for_team"');
  });
  it("its call looks like a call app: the clinic's logo, a live level meter for each side, a clock, and whose team the agent speaks for", async () => {
    const { demo, app } = setup();
    const html = await (await app.request(demo.trialLink("two-test-clinic"), { headers: NET })).text();
    for (const id of ["call-brand", "level-agent", "level-you", "speaker-name", "speaker-role"]) expect(html).toContain(`data-testid="${id}"`);
    expect(html).toMatch(/data-testid="call-brand"><img src="[^"]*example\.com\/logo\.png"/);
    expect(html).toMatch(/on behalf of the [^<]+ team/);
    expect(html).toContain('id="clock"');
    expect(html).toContain("getOutputVolume");
    expect(html).toContain("getInputVolume");
  });
  it("the rep's open question is the team's promise, never the clinic's", async () => {
    const tickets: any[] = [];
    const db = new Database(":memory:");
    db.exec("CREATE TABLE voice_settings (key TEXT PRIMARY KEY, value TEXT)");
    const demo = createClinicDemo({
      db,
      clinics: () => loadClinics(DIR),
      key: async () => "k",
      eleven: () => ({ link: async () => ({ agentId: "a", signedUrl: "wss://s" }), warm: async () => undefined }) as any,
      now: () => Date.parse("2026-12-01T10:00:00Z"),
      followUp: { file: (cl: any, _id: string, t: any) => (tickets.push({ clinic: cl.clinic, ...t }), { result: "ok" }), tickets: () => [], traceUrl: () => "", validTrace: () => false } as any,
    });
    const k = new URL(demo.trialLink("two-test-clinic"), "http://x").searchParams.get("k")!;
    demo.openTrial("two-test-clinic", k);
    const r = await demo.start("two-test-clinic", "203.0.113.9", undefined, "reception", k);
    const out = await demo.tool("two-test-clinic", r.call, "note_for_team", { need: "Do you keep call recordings?" });
    expect(tickets[0].clinic).toBe("The EpicDesk Clinic team");
    expect(out.result).toContain("Do not name the practice");
  });

  // asked for the website on a test call, the rep invented one; the file's site is now in the prompts
  it("the rep and the receptionist say the product's own website, and only that one", () => {
    const c = { ...loadClinics(DIR).get("two-test-clinic")!, sales: { ...FILE.sales, site: "epicdesk.app" } } as any;
    expect(salesPromptEn(c)).toContain('epicdesk.app, said "epicdesk dot app". Never give any other address.');
    expect(clinicPrompt(c)).toContain('epicdesk dot app');
    expect(salesPromptEn(loadClinics(DIR).get("two-test-clinic")!)).not.toContain("website:");
    // his words: "We could even actually clone her voice" (the practice's receptionist), only with her consent
    expect(salesPromptEn(c)).toContain("their receptionist's own voice");
    expect(salesPromptEn(c)).toContain("Only with her written consent");
  });
});
