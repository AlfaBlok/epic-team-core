import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clinicPrompt, createClinicDemo, loadClinics, mountClinicDemo } from "../src/clinicDemo.js";
import { roleIn, roleLearning, setupPrompt, withRoles } from "../src/clinicSetup.js";
import { clinicAgentSpec } from "../src/voiceAgentMaker.js";
import { readLearnings } from "../src/learnings.js";

// (Sam, 3 Dec: "I want to have the onboarding call for what the roles are, and I want to see that onboarding
// call resulting in lasting knowledge"): the set-up call asks who does what; on the owner's yes each role is one line of
// the receptionist's Learnings (the same writer and line an approved learning uses), so her next call routes to the person.

const NOW = Date.parse("2026-12-03T19:00:00Z");
const CLINIC = {
  slug: "sam-demo",
  clinic: "Sam's business",
  city: "Barcelona",
  lang: "en",
  kind: "a business",
  receptionist: "Clara",
  memory: "calls",
  payTest: true,
  workspace: "et-sam-demo-1",
  hours: { lunes: ["09:00-18:00"] },
  services: [{ name: "Intro call", price: "the team gives the price", minutes: 30 }],
};

let dir: string;
let learn: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "setup-roles-clinics-"));
  learn = fs.mkdtempSync(path.join(os.tmpdir(), "setup-roles-learn-"));
  process.env.CONSOLE_LEARNINGS_DIR = learn;
  fs.writeFileSync(path.join(dir, "sam-demo.json"), JSON.stringify(CLINIC, null, 2) + "\n");
});
afterEach(() => {
  delete process.env.CONSOLE_LEARNINGS_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(learn, { recursive: true, force: true });
});

function setup() {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE voice_settings (key TEXT PRIMARY KEY, value TEXT)");
  const writes: string[] = [];
  const demo = createClinicDemo({
    db,
    clinics: () => loadClinics(dir),
    key: async () => "k",
    eleven: () => ({ link: async () => ({ agentId: "a", signedUrl: "wss://signed/1" }), live: async () => ({ agentId: "agent_x", prompt: clinicAgentSpec(loadClinics(dir).get("sam-demo")!).prompt() }) }),
    now: () => NOW,
    writeClinic: async (slug, make, msg) => {
      const f = path.join(dir, `${slug}.json`);
      fs.writeFileSync(f, make(fs.readFileSync(f, "utf8")));
      writes.push(msg);
      return { state: "pushed" };
    },
  });
  const api = new Hono();
  mountClinicDemo(api, demo);
  return { demo, app: new Hono().route("/api", api), writes };
}
const post = (app: Hono, p: string, body: object = {}) => app.request(p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("the set-up call teaches who does what, as lasting knowledge", () => {
  it("notes each role, and on the owner's yes writes them into her Learnings; her next call's prompt routes to them", async () => {
    const { app, demo, writes } = setup();
    const k = new URL(`http://x${demo.setupLink("sam-demo")}`).searchParams.get("k")!;
    const s = (await (await post(app, `/api/public/clinic/sam-demo/setup/calls?k=${k}`)).json()) as any;
    const tool = async (name: string, args: object = {}) => ((await (await post(app, `/api/public/clinic/sam-demo/calls/${s.call}/tool`, { name, args })).json()) as any).result as string;
    expect(await tool("confirm_roles")).toMatch(/nadie apuntado/);
    expect(await tool("add_role", { person: "Ana" })).toMatch(/^Falta/);
    expect(await tool("add_role", { person: "Ana", role: "billing", handles: "invoices and payments" })).toMatch(/^Apuntado 1/);
    expect(await tool("add_role", { person: "Marc", handles: "bookings" })).toMatch(/^Apuntado 2/);
    expect(await tool("add_role", { person: "Sam", handles: "partnerships" })).toMatch(/^Apuntado 3/);
    // a change replaces the one with that number
    expect(await tool("add_role", { person: "Marc", role: "front desk", handles: "bookings and changes to bookings", number: "2" })).toMatch(/^Apuntado 2/);
    expect(await tool("confirm_roles", { said_yes: "yes" })).toMatch(/^Aprendido: 3 personas/);

    const l = readLearnings("sam-demo-receptionist");
    expect(l.lines.map((x) => x.text)).toEqual([
      "Ana (billing): invoices and payments. Pass every message about that to Ana, by name.",
      "Marc (front desk): bookings and changes to bookings. Pass every message about that to Marc, by name.",
      "Sam: partnerships. Pass every message about that to Sam, by name.",
    ]);
    // the line says it came from the set-up call, and the chapter file is the one an approved learning writes
    const raw = fs.readFileSync(path.join(learn, "sam-demo-receptionist.md"), "utf8");
    expect(raw).toContain(`- 2026-12-03 · Ana (billing): invoices and payments. Pass every message about that to Ana, by name. · from set-up call ${s.call}, roles confirmed by the owner`);
    // the clinic file keeps them as its record
    await new Promise((r) => setImmediate(r));
    const file = JSON.parse(fs.readFileSync(path.join(dir, "sam-demo.json"), "utf8"));
    expect(file.roles).toHaveLength(3);
    expect(file.rolesFromCall).toBe(s.call);
    expect(writes.some((m) => /roles set on its set-up call/.test(m))).toBe(true);
    expect(loadClinics(dir).get("sam-demo")).toBeTruthy(); // the file still loads

    // her next call: the receptionist's prompt carries them, with the routing rule
    const p = clinicAgentSpec(loadClinics(dir).get("sam-demo")!).prompt();
    expect(p).toMatch(/# What you learned[\s\S]*- Ana \(billing\): invoices and payments. Pass every message about that to Ana, by name\./);
    expect(p).toMatch(/start the need with "For <name>:"/);
    const live = (await (await app.request("/api/clinic-demo/live-prompt/sam-demo")).json()) as any;
    expect(live.learnings).toContain("Sam: partnerships. Pass every message about that to Sam, by name.");

    // confirmed again: nothing written twice
    expect(await tool("confirm_roles", { said_yes: "yes" })).toMatch(/^Aprendido/);
    expect(readLearnings("sam-demo-receptionist").lines).toHaveLength(3);
  });

  it("the set-up script asks who does what, and the role tools clean what they get", () => {
    const p = setupPrompt(CLINIC as any);
    expect(p).toMatch(/Quién hace qué/);
    expect(p).toMatch(/Solo con su sí, llama a confirm_roles/);
    expect(roleIn({ person: "  Ana ", handles: "billing\n·x" })).toEqual({ person: "Ana", handles: "billing ,x" });
    expect(roleIn({ person: "A", handles: "billing" })).toBeUndefined();
    expect(roleIn({ person: "Ana", role: "billing" })).toEqual({ person: "Ana", role: "billing", handles: "billing" });
    expect(roleLearning({ person: "Ana", handles: "facturas" })).toBe("Ana: facturas. Pasa cada mensaje sobre eso a Ana, por su nombre.");
    expect(JSON.parse(withRoles(JSON.stringify({ slug: "x", extra: 1 }), [{ person: "Ana", handles: "billing" }], "cc_1", "t"))).toEqual({ slug: "x", extra: 1, roles: [{ person: "Ana", handles: "billing" }], rolesFromCall: "cc_1", rolesAt: "t" });
    expect(clinicPrompt({ ...CLINIC, lang: "es" } as any)).toMatch(/«Para <nombre>:»/);
  });
});

describe("an English clinic's set-up call is in English", () => {
  it("greets and speaks English when the clinic is English", async () => {
    const { setupGreeting, setupPrompt } = await import("../src/clinicSetup.js");
    const c = { slug: "acme", clinic: "Acme", city: "Barcelona", receptionist: "Clara", lang: "en" };
    expect(setupGreeting(c)).toMatch(/^Hi, I'm the set-up assistant for Acme/);
    expect(setupPrompt(c)).toMatch(/hablas siempre en inglés/);
    expect(setupGreeting({ ...c, lang: "es" })).toMatch(/^Hola/);
  });
});
