import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createClinicDemo, loadClinics, mountClinicDemo } from "../src/clinicDemo.js";
import { oursGreeting, oursPromptEn } from "../src/clinicOurs.js";

// The owner's note (1 Dec): the company's own agent, "not me, my agent", in his own voice, trained on every question,
// open to anyone from the landing page, with a call with him still offered.
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "clinics-ours-"));
const FILE = {
  slug: "our-co",
  clinic: "Our Co",
  city: "Barcelona",
  lang: "en",
  ours: { name: "Sam's agent", person: "Sam", voiceId: "voice-sam" },
  hours: { lunes: ["10:00-18:00"] },
  services: [{ name: "Front desk", price: "150 euro a month" }],
  sales: { company: "Our Co", what: "One AI receptionist on every channel.", price: "from 150 euro a month", trialDays: 30, setup: "One call.", followUp: "a call with Sam", contact: "hello@example.com" },
  training: Array.from({ length: 9 }, (_, i) => ({ lesson: `The pilot, lesson ${i}: the first month is a free pilot.`, from: "the owner's note" })),
};
fs.writeFileSync(path.join(DIR, "our-co.json"), JSON.stringify(FILE));
const NET = { "cf-connecting-ip": "203.0.113.7", "content-type": "application/json" };

function setup() {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE voice_settings (key TEXT PRIMARY KEY, value TEXT)");
  const voices: string[] = [];
  const demo = createClinicDemo({
    db,
    clinics: () => loadClinics(DIR),
    key: async () => "k",
    eleven: (c: any) => ({ link: async () => (voices.push(c.voiceId), { agentId: "a", signedUrl: "wss://signed/1" }), warm: async () => undefined }) as any,
    now: () => Date.parse("2026-12-01T22:00:00Z"),
  });
  const api = new Hono();
  // invites on: the made-up demos need one from the internet, our own agent never does
  mountClinicDemo(api, demo, { invites: { valid: () => undefined } as any });
  return { app: new Hono().route("/api", api), voices };
}

describe("the company's own agent", () => {
  const c = loadClinics(DIR).get("our-co")!;
  it("the file loads, with the person's cloned voice and the questions it is taught", () => {
    expect(c).toBeTruthy();
    expect(c.ours).toEqual({ name: "Sam's agent", person: "Sam", voiceId: "voice-sam" });
    expect(c.training!.length).toBeGreaterThan(8);
  });
  it("says it is his AI agent in his voice, offers a call with him, and claims only what the claims list allows", () => {
    const p = oursPromptEn(c);
    expect(p).toContain("You are Sam's agent: the AI agent of Sam");
    expect(p).toContain("an AI clone he made from his own recordings");
    expect(p).toContain("free pilot");
    expect(p).toContain("150 euro a month");
    expect(p).toContain("book_follow_up");
    expect(p).toContain("SOC 2 Type II and ISO 27001");
    expect(p).toContain("Never say it knows, recognises or remembers each patient across channels");
    expect(p).toContain("Never say no audio is kept, that data stays in the EU");
    // the certifications appear only in the one "never" sentence
    for (const w of ["HIPAA", "GDPR certified", "medical grade"]) expect(p.split(w).length - 1).toBe(1);
    expect(p).toContain("Never claim a certification: not HIPAA, not GDPR certified, not medical grade");
    expect(oursGreeting(c)).toMatch(/^Hi, I'm Sam's agent: an AI that speaks with Sam's own voice/);
  });
  it("anyone opens the page and starts a call without an invite, in his voice", async () => {
    const { app, voices } = setup();
    const page = await app.request("/api/public/clinic/our-co", { headers: NET });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("Talk to Sam&#39;s agent");
    expect(html).toContain("Rather talk to Sam?");
    expect(html).not.toContain("never the audio");
    const r = await app.request("/api/public/clinic/our-co/calls", { method: "POST", headers: NET, body: "{}" });
    expect(r.status).toBe(201);
    expect(voices).toEqual(["voice-sam"]);
  });
});

describe("the home repo's clinic files", () => {
  it("every one loads: a file the schema refuses is skipped in production, so its page answers 404", () => {
    const dir = path.resolve(__dirname, "../../../../docs/clinics");
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
    expect(loadClinics(dir).size).toBe(files.length);
  });
});

describe("an English page's call limits", () => {
  it("are said in English", async () => {
    const { app } = setup();
    let last: Response | undefined;
    for (let i = 0; i < 4; i++) last = await app.request("/api/public/clinic/our-co/calls", { method: "POST", headers: NET, body: "{}" });
    expect(last!.status).toBe(429);
    expect((await last!.json()).error.message).toBe("You have made several calls in a row. Please try again in an hour.");
  });
});
