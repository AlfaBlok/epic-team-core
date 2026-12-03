import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLINIC_TOOLS, createClinicDemo, loadClinics, mountClinicDemo } from "../src/clinicDemo.js";
import { clinicAgentSpec, specHash } from "../src/voiceAgentMaker.js";
import { LEARN_TOOL } from "../src/clinicLearn.js";
import { mountClinicWorkspace } from "../src/clinicWorkspace.js";
import { readLearnings } from "../src/learnings.js";

// A call agent proposes a learning, the practice checks it, then it learns. The owner's example:
// "María prefiere las citas los viernes a las 16:00".
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "e10s40-clinics-"));
const base = { city: "Galway", hours: { lunes: ["08:30-13:00"], martes: ["08:30-13:00"], viernes: ["08:30-17:00"] }, services: [{ name: "Check-up", price: "65 euro", minutes: 30 }] };
fs.writeFileSync(path.join(DIR, "harbour-dental-demo.json"), JSON.stringify({ slug: "harbour-dental-demo", clinic: "Harbour Dental", madeUp: true, lang: "en", receptionist: "Aoife", workspace: "et-harbour", ...base }));
fs.writeFileSync(path.join(DIR, "sonrisa-demo.json"), JSON.stringify({ slug: "sonrisa-demo", clinic: "Clínica Sonrisa", madeUp: true, lang: "es", receptionist: "Lucía", ...base }));
fs.writeFileSync(path.join(DIR, "real-clinic.json"), JSON.stringify({ slug: "real-clinic", clinic: "Real Clinic", lang: "en", receptionist: "Ann", ...base }));
const now = Date.parse("2026-12-03T10:00:00Z");

let learn: string;
beforeEach(() => {
  learn = fs.mkdtempSync(path.join(os.tmpdir(), "e10s40-learn-"));
  process.env.CONSOLE_LEARNINGS_DIR = learn;
});
afterEach(() => {
  delete process.env.CONSOLE_LEARNINGS_DIR;
  fs.rmSync(learn, { recursive: true, force: true });
});

function setup() {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE voice_settings (key TEXT PRIMARY KEY, value TEXT)");
  const demo = createClinicDemo({ db, clinics: () => loadClinics(DIR), key: async () => "k", eleven: () => ({ link: async () => ({ agentId: "a", signedUrl: "wss://signed/1" }) }), now: () => now });
  const api = new Hono();
  mountClinicDemo(api, demo, {});
  mountClinicWorkspace(api, { clinics: () => loadClinics(DIR), tabs: () => [], chaptersHere: (s) => demo.chapters(s), callLinkHere: () => undefined, decideHere: (id, b) => demo.decideLearning(id, b) });
  return { db, demo, app: new Hono().route("/api", api) };
}
const clinic = (slug: string) => loadClinics(DIR).get(slug)!;
const spec = (slug: string) => clinicAgentSpec(clinic(slug));

describe("a receptionist proposes a learning; only an approved one reaches her next call", () => {
  it("her tools and instructions carry the proposal step, a caller's fact only where callers are remembered", () => {
    expect(CLINIC_TOOLS(clinic("sonrisa-demo")).map((t) => t.name)).toContain(LEARN_TOOL);
    expect(spec("sonrisa-demo").prompt()).toMatch(/# Aprender de las llamadas\n.*preferencia duradera.*La clínica lo revisa antes/);
    expect(spec("harbour-dental-demo").prompt()).toMatch(/# Learning from calls\n.*lasting preference.*The practice checks it before you use it/);
    expect(spec("real-clinic").prompt()).not.toMatch(/lasting preference/);
    expect(spec("real-clinic").prompt()).toMatch(/# Learning from calls/);
  });

  it("before and after: proposed on a call, pending in the inbox, not in her instructions; approved, her next call carries it", async () => {
    const { demo, app } = setup();
    const before = spec("sonrisa-demo");
    const a = await demo.start("sonrisa-demo", "10.0.0.1");
    const r = await demo.tool("sonrisa-demo", a.call, LEARN_TOOL, { about: "paciente", who: "María López", learning: "María López prefiere las citas los viernes a las 16:00" });
    expect(r.result).toMatch(/para que la clínica lo revise/);
    // pending: in the inbox to decide, never in her instructions
    const page = await (await app.request("/api/clinic-demo/chapters/sonrisa-demo")).text();
    expect(page).toContain("Lucía wants to learn this");
    expect(page).toContain("María López prefiere las citas los viernes a las 16:00");
    expect(page).toMatch(/<form method="post" action="learnings\/lp_[0-9a-f]+">/);
    expect(page).toMatch(/1 needs you/);
    expect(spec("sonrisa-demo").prompt()).not.toContain("viernes a las 16:00");
    expect(specHash(spec("sonrisa-demo"))).toBe(specHash(before));
    // approved (as a form post, the inbox's button): one line in her Learnings, and her next build carries it
    const id = demo.learnings("sonrisa-demo").pending[0].id;
    const res = await app.request(`/api/clinic-demo/chapters/learnings/${id}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "action=approve&text=Mar%C3%ADa+L%C3%B3pez+prefiere+las+citas+los+viernes+a+las+16%3A00" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/api/clinic-demo/chapters/sonrisa-demo#inbox");
    const chapter = readLearnings("sonrisa-demo-receptionist");
    expect(chapter.born).toBe(true);
    expect(chapter.lines.at(-1)).toMatchObject({ text: "María López prefiere las citas los viernes a las 16:00", from: `call ${a.call}, approved by the practice` });
    const after = spec("sonrisa-demo");
    expect(after.prompt()).toContain("# Lo que has aprendido (tus Learnings, síguelo en cada llamada)\n- María López prefiere las citas los viernes a las 16:00");
    expect(specHash(after)).not.toBe(specHash(before));
    const done = await (await app.request("/api/clinic-demo/chapters/sonrisa-demo")).text();
    expect(done).not.toContain("wants to learn this");
    expect(done).toMatch(/What she learned from calls<\/h3>\n<ul class="list" data-testid="learned"><li>María López prefiere/);
  });

  it("an edit is approved as edited; a rejected one never reaches her; a decided one cannot be decided again", async () => {
    const { demo } = setup();
    const a = await demo.start("harbour-dental-demo", "10.0.0.2");
    await demo.tool("harbour-dental-demo", a.call, LEARN_TOOL, { about: "caller", who: "Mary Dale", learning: "Mary Dale likes Fridays" });
    await demo.tool("harbour-dental-demo", a.call, LEARN_TOOL, { about: "practice", learning: "Parking is free behind the building after 6 pm" });
    const pending = demo.learnings("harbour-dental-demo").pending;
    const mary = pending.find((x) => x.about === "caller")!;
    const park = pending.find((x) => x.about === "practice")!;
    expect(mary.who).toBe("Mary Dale");
    await demo.decideLearning(mary.id, { action: "approve", text: "Mary Dale prefers appointments on Fridays at 16:00", by: "Sam" });
    await demo.decideLearning(park.id, { action: "reject", by: "Sam" });
    const p = spec("harbour-dental-demo").prompt();
    expect(p).toContain("- Mary Dale prefers appointments on Fridays at 16:00");
    expect(p).not.toContain("Mary Dale likes Fridays");
    expect(p).not.toContain("Parking is free");
    await expect(demo.decideLearning(park.id, { action: "approve" })).rejects.toMatchObject({ status: 409 });
    expect(readLearnings("harbour-dental-demo-receptionist").lines.map((l) => l.from)).toEqual([`call ${a.call}, approved by Sam`]);
  });

  it("a real clinic notes no caller's fact; a call proposes three at most", async () => {
    const { demo } = setup();
    const a = await demo.start("harbour-dental-demo", "10.0.0.3").catch(() => undefined);
    const b = await demo.start("real-clinic", "10.0.0.4").catch(() => undefined);
    // a real clinic's receptionist answers only on a plan: its proposal step is judged without a live call
    expect(b).toBeUndefined();
    for (let i = 0; i < 5; i++) await demo.tool("harbour-dental-demo", a!.call, LEARN_TOOL, { about: "practice", learning: `The practice fact number ${i}` });
    expect(demo.learnings("harbour-dental-demo").pending).toHaveLength(3);
  });

  it("the clinic's own workspace decides only its own clinic's proposals", async () => {
    const { demo, app } = setup();
    const a = await demo.start("sonrisa-demo", "10.0.0.5");
    await demo.tool("sonrisa-demo", a.call, LEARN_TOOL, { about: "clinica", learning: "Los sábados abre de 9 a 13" });
    const id = demo.learnings("sonrisa-demo").pending[0].id;
    // Harbour Dental's workspace cannot decide Sonrisa's proposal
    expect((await app.request(`/api/tenants/et-harbour/clinic/learnings/${id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "approve" }) })).status).toBe(404);
    expect(demo.learnings("sonrisa-demo").pending).toHaveLength(1);
    const h = await demo.start("harbour-dental-demo", "10.0.0.6");
    await demo.tool("harbour-dental-demo", h.call, LEARN_TOOL, { about: "practice", learning: "Saturday mornings are for emergencies only" });
    const hid = demo.learnings("harbour-dental-demo").pending[0].id;
    const res = await app.request(`/api/tenants/et-harbour/clinic/learnings/${hid}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "action=approve&text=Saturday+mornings+are+for+emergencies+only" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/api/tenants/et-harbour/clinic/chapters#inbox");
    expect(spec("harbour-dental-demo").prompt()).toContain("- Saturday mornings are for emergencies only");
  });
});
