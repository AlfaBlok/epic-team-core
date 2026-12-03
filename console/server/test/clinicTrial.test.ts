import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { clinicGreeting, clinicPage, clinicPrompt, createClinicDemo, loadClinics, mountClinicDemo } from "../src/clinicDemo.js";
import { createInvites } from "../src/clinicInvites.js";

// Each listed clinic gets its own agent, set up from its website, reached only by
// its magic link; the agent is made when the link is first opened and its 14 free days count from then.
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "clinics-trial-"));
fs.writeFileSync(
  path.join(DIR, "cork-lee-test-dental.json"),
  JSON.stringify({
    slug: "cork-lee-test-dental",
    clinic: "Lee Test Dental",
    city: "Cork",
    lang: "en",
    voiceAccent: "irish",
    receptionist: "Aoife",
    hours: { lunes: ["09:00-17:00"], martes: ["09:00-17:00"] },
    services: [{ name: "Check-up", price: "60 euro" }],
    sales: { company: "EpicDesk Clinic", what: "An AI receptionist.", price: "150 euro a month per clinic", trialDays: 14, setup: "One call.", followUp: "a short call with Sam" },
    trial: { from: "https://leetestdental.example.ie/", read: "2026-11-29", days: 14 },
  }),
);
let NOW = Date.parse("2026-11-30T10:00:00Z");
const NET = { "cf-connecting-ip": "203.0.113.9" };

function setup() {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE voice_settings (key TEXT PRIMARY KEY, value TEXT)");
  let warmed = 0;
  const demo = createClinicDemo({
    db,
    clinics: () => loadClinics(DIR),
    key: async () => "k",
    eleven: () => ({ link: async () => ({ agentId: "a", signedUrl: "wss://signed/1" }), warm: async () => void warmed++ }) as any,
    now: () => NOW,
  });
  const api = new Hono();
  mountClinicDemo(api, demo, { invites: createInvites({ db, now: () => NOW }) });
  return { demo, db, app: new Hono().route("/api", api), warmed: () => warmed };
}
const k = (link: string) => new URL(link, "http://x").searchParams.get("k")!;

describe("a trial clinic's own agent and its magic link", () => {
  it("its plain page and ring page answer 404: only the magic link reaches it", async () => {
    const { app } = setup();
    expect((await app.request("/api/public/clinic/cork-lee-test-dental", { headers: NET })).status).toBe(404);
    expect((await app.request("/api/public/clinic/cork-lee-test-dental/llamada", { headers: NET })).status).toBe(404);
    expect((await app.request("/api/public/clinic/cork-lee-test-dental/trial?k=wrong", { headers: NET })).status).toBe(404);
  });
  it("the magic link opens its own page, makes its agent and starts 14 free days", async () => {
    const { app, demo, warmed } = setup();
    const link = demo.trialLink("cork-lee-test-dental");
    expect(demo.trial("cork-lee-test-dental").openedAt).toBeNull();
    const r = await app.request(link, { headers: NET });
    expect(r.status).toBe(200);
    const h = await r.text();
    expect(h).toContain("Aoife, Lee Test Dental's own receptionist.");
    expect(h).toContain("leetestdental.example.ie");
    expect(h).toContain("until 14 December");
    expect(h).toMatch(/href="[^"]*\/clinics\/cork-lee-test-dental\/activar"/);
    expect(warmed()).toBe(1);
    expect(demo.trial("cork-lee-test-dental")).toMatchObject({ openedAt: "2026-11-30T10:00:00.000Z", on: true });
    // a second open keeps the first day
    NOW += 86_400_000;
    await app.request(link, { headers: NET });
    expect(demo.trial("cork-lee-test-dental").openedAt).toBe("2026-11-30T10:00:00.000Z");
    NOW = Date.parse("2026-11-30T10:00:00Z");
  });
  it("a call starts only with the link's key, while the free days last", async () => {
    const { app, demo } = setup();
    const link = demo.trialLink("cork-lee-test-dental");
    await app.request(link, { headers: NET });
    const call = (trial?: string) => app.request("/api/public/clinic/cork-lee-test-dental/calls", { method: "POST", headers: { "content-type": "application/json", ...NET }, body: JSON.stringify(trial ? { trial } : {}) });
    expect((await call()).status).toBe(409);
    expect((await call("0".repeat(24))).status).toBe(409);
    expect((await call(k(link))).status).toBe(201);
    NOW = Date.parse("2026-12-15T10:00:00Z");
    const late = await call(k(link));
    expect(late.status).toBe(409);
    expect((await late.json()).error.message).toMatch(/free days/);
    NOW = Date.parse("2026-11-30T10:00:00Z");
  });
  it("its prompt says it was set up from the website, gathers what would help and promises nothing on the spot", () => {
    const c = loadClinics(DIR).get("cork-lee-test-dental")!;
    const p = clinicPrompt(c);
    expect(p).toContain("set up from the practice's own public website (https://leetestdental.example.ie/)");
    expect(p).toContain("If the caller is from Lee Test Dental itself");
    expect(p).toContain("You answer nothing on the spot about the deal");
    expect(p).not.toContain("the EpicDesk Clinic demo");
    // her first words say she was made for the practice and already knows it, and that she is an AI
    expect(clinicGreeting(c)).toBe("Hello, Aoife here, the AI receptionist made for Lee Test Dental. I already know your hours, your prices and your team. Ring me the way a patient would, or ask me anything. How can I help?");
  });
  it("the owner's view lists each trial with its magic link", async () => {
    const { app } = setup();
    const j = await (await app.request("/api/clinic-demo/trials")).json();
    expect(j.trials).toHaveLength(1);
    expect(j.trials[0]).toMatchObject({ slug: "cork-lee-test-dental", from: "https://leetestdental.example.ie/", openedAt: null });
    expect(j.trials[0].publicTrial).toMatch(/cork-lee-test-dental(\/trial)?\?k=[a-f0-9]{24}$/);
  });
  // the public link is /clinics/<slug>?k= (no "trial" in the address), and the page's Keep button points at the clinic's own public payment page (a relative link would lose the slug there).
  it("the public magic link carries no 'trial', and the page still reaches its payment page", async () => {
    const was = process.env.CONSOLE_CLINIC_DEMO_URL;
    process.env.CONSOLE_CLINIC_DEMO_URL = "https://epicteam.app/";
    try {
      const { app, demo } = setup();
      const j = await (await app.request("/api/clinic-demo/trials")).json();
      expect(j.trials[0].publicTrial).toMatch(/^https:\/\/epicteam\.app\/clinics\/cork-lee-test-dental\?k=[a-f0-9]{24}$/);
      expect(j.trials[0].publicTrial).not.toContain("trial");
      const h = await (await app.request(demo.trialLink("cork-lee-test-dental"), { headers: NET })).text();
      expect(h).toContain('href="https://epicteam.app/clinics/cork-lee-test-dental/activar"');
    } finally {
      if (was === undefined) delete process.env.CONSOLE_CLINIC_DEMO_URL;
      else process.env.CONSOLE_CLINIC_DEMO_URL = was;
    }
  });
  it("an open with t=test is logged as test, apart from a clinic's own opens", async () => {
    const { app, demo } = setup();
    const link = demo.trialLink("cork-lee-test-dental");
    expect((await app.request(`${link}&t=test`, { headers: NET })).status).toBe(200);
    await app.request(`${link}&t=test`, { headers: NET });
    await app.request(link, { headers: NET });
    expect(demo.trialCounts("cork-lee-test-dental")).toMatchObject({ opens: 1, testOpens: 2 });
    const j = await (await app.request("/api/clinic-demo/trials")).json();
    expect(j.trials[0].counts).toMatchObject({ opens: 1, testOpens: 2, calls: 0 });
  });
  it("the reset before the real send clears the first open, the free days and every count", async () => {
    const { app, demo } = setup();
    const link = demo.trialLink("cork-lee-test-dental");
    await app.request(`${link}&t=test`, { headers: NET });
    const call = await app.request("/api/public/clinic/cork-lee-test-dental/calls", { method: "POST", headers: { "content-type": "application/json", ...NET }, body: JSON.stringify({ trial: k(link) }) });
    expect(call.status).toBe(201);
    expect(demo.trialCounts("cork-lee-test-dental")).toMatchObject({ testOpens: 1, calls: 1 });
    const r = await app.request("/api/clinic-demo/trials/reset", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slugs: ["cork-lee-test-dental"] }) });
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.reset[0].removed).toMatchObject({ testOpens: 1, calls: 1 });
    expect(j.reset[0].after).toEqual({ opens: 0, testOpens: 0, calls: 0, bookings: 0, scans: 0, openedAt: null });
    expect(demo.trial("cork-lee-test-dental").openedAt).toBeNull();
    // the clinic's own first open after the send starts its 14 days afresh
    NOW = Date.parse("2026-12-03T09:00:00Z");
    await app.request(link, { headers: NET });
    expect(demo.trial("cork-lee-test-dental")).toMatchObject({ openedAt: "2026-12-03T09:00:00.000Z", on: true });
    expect(demo.trialCounts("cork-lee-test-dental")).toMatchObject({ opens: 1, testOpens: 0 });
    NOW = Date.parse("2026-11-30T10:00:00Z");
    expect((await app.request("/api/clinic-demo/trials/reset", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(400);
  });
  it("the page loads in the clinic's own look, a big call-her-now button and her first words to hear", async () => {
    const { app, demo } = setup();
    const html = await (await app.request(demo.trialLink("cork-lee-test-dental"), { headers: NET })).text();
    expect(html).toContain('data-testid="clinic-look"');
    expect(html).toContain('data-testid="call-now"');
    expect(html).toContain("Call Aoife now");
    expect(html).toContain("She already knows Lee Test Dental");
    expect(html).toContain("the AI receptionist made for Lee Test Dental");
    const c = loadClinics(DIR).get("cork-lee-test-dental")!;
    const page = clinicPage(
      { ...c, brand: { color: "#0087BE", font: { heading: "Raleway", body: "Open Sans" }, from: "https://www.leetestdental.example.ie/" } },
      { trial: { openedAt: null, endsAt: "2026-12-14T10:00:00Z", days: 14, on: true, look: { shot: "data:image/webp;base64,AA", logo: "data:image/webp;base64,BB" }, first: { words: clinicGreeting(c), mp3: "data:audio/mpeg;base64,CC" } } },
    );
    expect(page).toContain("--cc:#0087BE");
    // the clinic's fonts from our own copies, never Google's
    expect(page).toContain('@font-face{font-family:"Raleway";font-weight:400 700;font-display:swap;src:url(/clinics/fonts/gf-raleway.woff2) format("woff2")}');
    expect(page).toContain('font-family:"Open Sans"');
    expect(page).not.toMatch(/googleapis|gstatic/);
    expect(page).toContain('src="data:image/webp;base64,AA"');
    expect(page).toContain('data-testid="hear-first"');
    expect(page).toContain('<audio id="first-audio"');
    expect(page).toContain("<span>leetestdental.example.ie</span>");
  });
});
