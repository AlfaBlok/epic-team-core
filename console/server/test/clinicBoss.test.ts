import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createClinicDemo, loadClinics, mountClinicDemo } from "../src/clinicDemo.js";
import { BOSS_TOOLS, bossGreeting, bossPromptEn } from "../src/clinicBoss.js";
import { clinicAgentSpec } from "../src/voiceAgentMaker.js";
import { createInvites } from "../src/clinicInvites.js";

// The owner's note of 2 Dec: the patient's call screen in the clinic's look, then boss mode: a second agent
// with the same name, voice and context that drives the screen (sample inbox, objectives, key results).
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "clinics-boss-"));
const DIR = path.join(HOME, "docs/clinics");
fs.mkdirSync(DIR, { recursive: true });
const real = JSON.parse(fs.readFileSync(path.join(__dirname, "../../../../docs/clinics/harbour-dental-demo.json"), "utf8"));
fs.writeFileSync(path.join(DIR, "harbour-dental-demo.json"), JSON.stringify({ ...real, voiceId: "voice-aoife", voiceAccent: undefined }));
fs.writeFileSync(path.join(DIR, "harbour-dental-demo.team.webp"), Buffer.from("RIFF0000WEBP"));
fs.writeFileSync(path.join(DIR, "harbour-dental-demo.logo.webp"), Buffer.from("RIFF0000WEBP"));
const NET = { "cf-connecting-ip": "203.0.113.9" };

function setup() {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE voice_settings (key TEXT PRIMARY KEY, value TEXT)");
  const made: any[] = [];
  const demo = createClinicDemo({
    db,
    clinics: () => loadClinics(DIR),
    home: () => HOME,
    key: async () => "k",
    eleven: (c: any) => ({ link: async () => ({ agentId: "a", signedUrl: "wss://signed/1" }), warm: async () => void made.push(c) }) as any,
    now: () => Date.parse("2026-12-02T10:00:00Z"),
  });
  const api = new Hono();
  mountClinicDemo(api, demo, { invites: createInvites({ db }) });
  return { demo, db, app: new Hono().route("/api", api), made };
}

describe("the two-sided demo", () => {
  const c = loadClinics(DIR).get("harbour-dental-demo")!;
  it("boss mode is a second agent with her name, her voice and the practice's facts", () => {
    const rec = clinicAgentSpec(c, "reception");
    const boss = clinicAgentSpec(c, "boss");
    expect(boss.role).toBe("boss");
    expect(boss.name).not.toBe(rec.name);
    expect(boss.keptAs).not.toBe(rec.keptAs);
    expect(boss.voiceId).toBe(rec.voiceId);
    const p = boss.prompt();
    expect(p).toContain("You are Aoife, the same Aoife who answers Harbour Dental's phone");
    for (const fact of ["Scale and polish: 80 euro", "PRSI", "Teeth whitening is booked only after a check-up"]) {
      expect(p).toContain(fact);
      expect(rec.prompt()).toContain(fact);
    }
    expect(boss.tools().map((t) => t.name)).toEqual(BOSS_TOOLS.map((t) => t.name));
    expect(boss.transfers).toEqual([]);
  });
  it("its first words say the switch, the sample inbox and his words' three numbers", () => {
    const g = bossGreeting(c);
    expect(g).toContain("switched over to internal mode");
    expect(g).toContain("speaking to you as my boss");
    expect(g).toContain("3 patients are waiting for an answer, 10 were booked in today");
    expect(g).toContain("something urgent in your personal inbox, from Sinéad, your wife");
    expect(bossPromptEn(c)).toContain("Never read out a list they can see");
  });
  it("the page opens only on its private link, in the clinic's look, saying web now, WhatsApp or phone the same", async () => {
    const { demo, app, made } = setup();
    expect((await app.request("/api/public/clinic/harbour-dental-demo/demo", { headers: NET })).status).toBe(404);
    expect((await app.request("/api/public/clinic/harbour-dental-demo/demo?k=000000000000000000000000", { headers: NET })).status).toBe(404);
    const r = await app.request(demo.demoLink("harbour-dental-demo"), { headers: NET });
    expect(r.status).toBe(200);
    const h = await r.text();
    expect(h).toContain("This call runs on the web.</b> It could just as well be on WhatsApp or a normal phone.");
    expect(h).toContain("--brand:#1F6F80");
    expect(h).toContain("data:image/webp;base64,");
    expect(h).toContain('data-testid="boss-switch"');
    expect(h).toContain('say "I\'m the boss"');
    // both doors warmed when the page opens, so the switch is one new line
    await new Promise((ok) => setTimeout(ok, 0));
    expect(made.length).toBeGreaterThanOrEqual(2);
  });
  it("its key opens both calls from the internet without an invite; boss mode needs the key", async () => {
    const { demo, app, db } = setup();
    const k = new URL(demo.demoLink("harbour-dental-demo"), "http://x").searchParams.get("k")!;
    const call = (b: object) => app.request("/api/public/clinic/harbour-dental-demo/calls", { method: "POST", headers: { ...NET, "content-type": "application/json" }, body: JSON.stringify(b) });
    expect((await call({})).status).toBe(403);
    expect((await call({ mode: "boss" })).status).toBe(403);
    expect((await call({ demo: k })).status).toBe(201);
    const b = await call({ demo: k, mode: "boss" });
    expect(b.status).toBe(201);
    expect((db.prepare("SELECT kind FROM clinic_calls ORDER BY rowid").all() as { kind: string }[]).map((x) => x.kind)).toEqual(["reception", "boss"]);
    // boss calls count apart from the patient side's; the private link allows ten an hour a side
    for (let i = 0; i < 9; i++) expect((await call({ demo: k })).status).toBe(201);
    expect((await call({ demo: k })).status).toBe(429);
    expect((await call({ demo: k, mode: "boss" })).status).toBe(201);
  });
});
