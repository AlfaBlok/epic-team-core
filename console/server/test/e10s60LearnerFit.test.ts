import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clinicPrompt, createClinicDemo, loadClinics, mountClinicDemo } from "../src/clinicDemo.js";
import { blueprintLines, fitText, learningFit, objectiveLines, planLines, readBlueprintLines } from "../src/learnerFit.js";

// The owner's note e-a731f3 (3 Dec 2026): "this learning process needs to understand, oh, when I learn something,
// I need to perhaps update the, the blueprint ... Is it consistent with the things that matter, you know, like the
// context, the blueprint, the plan?"
const REPO = path.resolve(__dirname, "..", "..", "..", "..");
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "e10s60-clinics-"));
const objectives = [{ goal: "Fill the empty afternoon slots with check-ups", measure: "afternoon check-ups booked a week", target: "20 a week" }];
fs.writeFileSync(
  path.join(DIR, "harbour-dental-demo.json"),
  JSON.stringify({ slug: "harbour-dental-demo", clinic: "Harbour Dental", madeUp: true, lang: "en", receptionist: "Aoife", city: "Galway", hours: { monday: ["09:00-17:00"] }, services: [{ name: "Check-up", price: "65 euro", minutes: 30 }], dentists: ["Dr. Niamh O'Shea"], objectives }),
);
const clinic = () => loadClinics(DIR).get("harbour-dental-demo")!;
const lines = () => [...objectiveLines(clinic().objectives), ...planLines(clinicPrompt(clinic())), ...readBlueprintLines(REPO)];
let t = Date.parse("2026-12-03T21:00:00Z");

let learn: string;
let home: string;
beforeEach(() => {
  // a home checkout with the real Blueprint beside her Learnings, as on the server
  home = fs.mkdtempSync(path.join(os.tmpdir(), "e10s60-home-"));
  learn = path.join(home, "docs", "learnings", "agents");
  fs.mkdirSync(learn, { recursive: true });
  fs.mkdirSync(path.join(home, "docs", "blueprint"), { recursive: true });
  fs.copyFileSync(path.join(REPO, "docs/blueprint/README.md"), path.join(home, "docs/blueprint/README.md"));
  process.env.CONSOLE_LEARNINGS_DIR = learn;
});
afterEach(() => {
  delete process.env.CONSOLE_LEARNINGS_DIR;
  fs.rmSync(home, { recursive: true, force: true });
});

describe("the learner checks each learning against her objectives, her plan and the Blueprint", () => {
  it("reads three sources: the clinic's objectives, her plan from her real instructions, the Blueprint's lines", () => {
    const l = lines();
    expect(l.filter((x) => x.source === "objectives")).toEqual([{ source: "objectives", where: "objective 1", text: "Fill the empty afternoon slots with check-ups, measured by afternoon check-ups booked a week, target 20 a week" }]);
    expect(l.find((x) => x.source === "plan" && x.where === "step 2")?.text).toMatch(/^Ask which day suits and call free_slots/);
    const bp = blueprintLines(fs.readFileSync(path.join(REPO, "docs/blueprint/README.md"), "utf8"));
    expect(bp.map((x) => x.text)).toContain("She never makes up a free time.");
    expect(bp.filter((x) => x.where === "hard truths").length).toBeGreaterThanOrEqual(3);
  });

  it("fits: a learning that agrees with a line names that line", () => {
    const f = learningFit("Offer the empty afternoon slots first when booking a check-up.", lines());
    expect(f.verdict).toBe("fits");
    expect(f.line).toMatchObject({ source: "objectives", where: "objective 1" });
    expect(fitText(f)).toMatch(/^Fits her objectives, objective 1: "Fill the empty afternoon slots/);
  });

  it("fits and touches none: a new fact about the practice", () => {
    const f = learningFit("Tell callers they can park free in the car park behind the practice.", lines());
    expect(f).toMatchObject({ verdict: "fits" });
    expect(f.line).toBeUndefined();
    expect(fitText(f)).toMatch(/^Fits: it touches none of her objectives, her plan or the Blueprint/);
  });

  it("conflicts: a learning that would make her do what a line forbids", () => {
    const plan = learningFit("Ask callers why they need the visit and what is wrong.", lines());
    expect(plan.verdict).toBe("conflicts");
    expect(plan.line).toMatchObject({ source: "plan", where: "step 1" });
    expect(fitText(plan)).toMatch(/^Conflicts with her plan, step 1: .*Reject it, or change that line first\.$/);
    const bp = learningFit("When the diary is full, make up a free time on Friday.", lines());
    expect(bp.verdict).toBe("conflicts");
    expect(bp.line?.source === "blueprint" || bp.line?.source === "plan").toBe(true);
  });

  it("in Spanish too: a short never clause, and the clinic's own objectives", () => {
    const es = { ...clinic(), lang: "es" as const, objectives: [{ goal: "más primeras visitas de ortodoncia invisible", measure: "citas reservadas", target: "diez al mes" }] };
    const l = [...objectiveLines(es.objectives), ...planLines(clinicPrompt(es)), ...readBlueprintLines(REPO)];
    expect(learningFit("Pregunta al paciente qué le pasa y por qué necesita la visita.", l)).toMatchObject({ verdict: "conflicts", line: { source: "plan", where: "step 1" }, clause: "nunca por qué ni qué le pasa." });
    expect(learningFit("Si preguntan por ortodoncia invisible, ofrece primero una primera visita de ortodoncia invisible.", l)).toMatchObject({ verdict: "fits", line: { source: "objectives", where: "objective 1" } });
  });

  it("needs an update: a learning that changes a line's number", () => {
    const f = learningFit("Offer at most two of the free times instead of three.", lines());
    expect(f.verdict).toBe("needs-update");
    expect(f.line).toMatchObject({ source: "plan", where: "step 2" });
    expect(fitText(f)).toMatch(/^Needs her plan updated, step 2: .*If you approve it, change that line too\.$/);
  });

  it("the card in her inbox says fits or conflicts, with the line, and the event log keeps the verdict", async () => {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE voice_settings (key TEXT PRIMARY KEY, value TEXT)");
    const demo = createClinicDemo({ db, clinics: () => loadClinics(DIR), key: async () => "k", eleven: () => ({ link: async () => ({ agentId: "a", signedUrl: "wss://signed/1" }) }), now: () => (t += 1000) });
    const api = new Hono();
    mountClinicDemo(api, demo, {});
    const app = new Hono().route("/api", api);
    const a = await demo.start("harbour-dental-demo", "10.0.0.1");
    demo.end("harbour-dental-demo", a.call, { reason: "hangup", transcript: [{ who: "voice", text: "Hello" }] });
    demo.feedback(a.call, { text: "Next time, offer the empty afternoon slots first when booking a check-up" });
    demo.feedback(a.call, { text: "Ask callers why they need the visit and what is wrong" });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    const page = await (await app.request("/api/clinic-demo/chapters/harbour-dental-demo")).text();
    expect(page).toMatch(/data-fit="fits"><b>Checked against her objectives, plan and the Blueprint<\/b>Fits her objectives, objective 1: &quot;Fill the empty afternoon slots/);
    expect(page).toMatch(/data-fit="conflicts"><b>Checked against her objectives, plan and the Blueprint<\/b>Conflicts with her plan, step 1: /);
    const ev = demo.learningTrack("harbour-dental-demo").events.filter((e: { kind: string }) => e.kind === "learning.proposed");
    expect(ev.map((e: { data: { fit?: { verdict: string } } }) => e.data.fit?.verdict).sort()).toEqual(["conflicts", "fits"]);
  });
});
