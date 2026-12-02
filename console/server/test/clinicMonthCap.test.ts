import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { CLINIC_MONTH_MINUTES, clinicMonthMinutes, createClinicDemo, loadClinics, mountClinicDemo } from "../src/clinicDemo.js";
import { startClinicPlan } from "../src/clinicPlan.js";

// a customer clinic's call minutes stop at its monthly cap (the €150 tier, 10 hours, the owner's yes).
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "clinics-cap-"));
const base = { city: "Madrid", hours: { lunes: ["09:00-14:00"] }, services: [{ name: "Limpieza", price: "60 euros" }], callsPerDay: 500 };
fs.writeFileSync(path.join(DIR, "real-clinica.json"), JSON.stringify({ ...base, slug: "real-clinica", clinic: "Clínica Real", monthMinutes: 20 }));
fs.writeFileSync(path.join(DIR, "tier-clinica.json"), JSON.stringify({ ...base, slug: "tier-clinica", clinic: "Clínica Tier" }));
fs.writeFileSync(path.join(DIR, "demo-clinica.json"), JSON.stringify({ ...base, slug: "demo-clinica", clinic: "Clínica Demo", madeUp: true }));
let NOW = Date.parse("2026-12-02T10:00:00Z");

function setup() {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE voice_settings (key TEXT PRIMARY KEY, value TEXT)");
  const demo = createClinicDemo({ db, clinics: () => loadClinics(DIR), key: async () => "k", eleven: () => ({ link: async () => ({ agentId: "a", signedUrl: "wss://signed" }) }), now: () => NOW });
  const api = new Hono();
  mountClinicDemo(api, demo);
  for (const slug of ["real-clinica", "tier-clinica"]) startClinicPlan(db, { slug, subscription: `sub_${slug}`, livemode: false, trialEnd: "2026-12-16T10:00:00Z", at: new Date(NOW).toISOString() });
  return { db, demo, app: new Hono().route("/api", api) };
}
let ip = 0;
const call = (app: Hono, slug: string) =>
  app.request(`/api/public/clinic/${slug}/calls`, { method: "POST", body: "{}", headers: { "cf-connecting-ip": `10.0.0.${++ip % 250}` } });
const end = (app: Hono, slug: string, id: string) => app.request(`/api/public/clinic/${slug}/calls/${id}/end`, { method: "POST", body: JSON.stringify({ reason: "ended", transcript: [] }) });

describe("a customer clinic's spend stops at its monthly cap", () => {
  it("the default cap is the €150 tier's 10 hours", () => {
    expect(CLINIC_MONTH_MINUTES).toBe(600);
  });
  it("calls stop once a whole call no longer fits under the cap; the month never passes it", async () => {
    const s = setup();
    let ok = 0;
    for (let i = 0; i < 10; i++) {
      const r = await call(s.app, "real-clinica");
      if (r.status !== 201) {
        expect(r.status).toBe(409);
        expect(((await r.json()) as any).error.code).toBe("month_cap");
        break;
      }
      ok++;
      NOW += 60_000;
    }
    // open calls count at their full 6 minutes: 3 fit under 20 minutes, the 4th would pass it
    expect(ok).toBe(3);
    expect(clinicMonthMinutes(s.db, "real-clinica", NOW)).toBeLessThanOrEqual(20);
    const cap = s.demo.caps().find((c) => c.slug === "real-clinica")!;
    expect(cap).toMatchObject({ customer: true, capMinutes: 20, usedMinutes: 18, stopped: true, over: false });
  });
  it("ended calls count at their real length, and the 1st of the month opens it again", async () => {
    NOW = Date.parse("2026-12-03T10:00:00Z");
    const s = setup();
    const r = await call(s.app, "real-clinica");
    const id = ((await r.json()) as any).call;
    NOW += 90_000;
    expect((await end(s.app, "real-clinica", id)).status).toBeLessThan(300);
    expect(clinicMonthMinutes(s.db, "real-clinica", NOW)).toBe(1.5);
    for (let i = 0; i < 3; i++) expect((await call(s.app, "real-clinica")).status).toBe(201);
    expect((await call(s.app, "real-clinica")).status).toBe(409);
    NOW = Date.parse("2027-01-01T00:05:00Z");
    expect((await call(s.app, "real-clinica")).status).toBe(201);
  });
  it("made-up demo clinics are not customers and have no cap; a customer on the tier shows 600", async () => {
    NOW = Date.parse("2026-12-04T10:00:00Z");
    const s = setup();
    for (let i = 0; i < 5; i++) expect((await call(s.app, "demo-clinica")).status).toBe(201);
    const caps = Object.fromEntries(s.demo.caps().map((c) => [c.slug, c]));
    expect(caps["demo-clinica"]).toMatchObject({ customer: false, capMinutes: null });
    expect(caps["tier-clinica"]).toMatchObject({ customer: true, capMinutes: 600, usedMinutes: 0, stopped: false });
    const r = await s.app.request("/api/clinic-demo/caps");
    expect(((await r.json()) as any).defaultCapMinutes).toBe(600);
  });
});
