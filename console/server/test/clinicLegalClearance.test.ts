import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CLINIC_PRIVACY, CLINIC_RETENTION_DAYS, clinicAgentBody, clinicPrompt, loadClinics, NO_HEALTH_QUESTIONS_EN, NO_HEALTH_QUESTIONS_ES, salesPromptEn } from "../src/clinicDemo.js";

// Legal clearance steps 1 and 2: every clinic agent keeps no call audio and the text
// only a week at ElevenLabs, and the receptionist never asks about symptoms or health.
const CLINICS = path.resolve(__dirname, "../../../../docs/clinics");

describe("Legal clearance: no call audio, short retention, no health questions", () => {
  it("every clinic agent is made with audio off and a short retention", () => {
    for (const lang of ["en", "es", "ca"] as const) {
      const body = clinicAgentBody({ lang: lang === "ca" ? "ca" : lang })("p", "hi", [], "x", [], lang) as any;
      expect(body.platform_settings.privacy).toEqual(CLINIC_PRIVACY);
      expect(body.platform_settings.privacy).toMatchObject({ record_voice: false, delete_audio: true, retention_days: 7 });
      expect(body.platform_settings.auth.enable_auth).toBe(true);
    }
    expect(CLINIC_RETENTION_DAYS).toBeLessThanOrEqual(7);
    expect(CLINIC_RETENTION_DAYS).toBeGreaterThan(0);
  });
  it("every clinic file's receptionist carries the no-health-questions rule, in its language", () => {
    if (!fs.existsSync(CLINICS)) return;
    const all = [...loadClinics(CLINICS).values()];
    expect(all.length).toBeGreaterThan(0);
    for (const c of all) {
      const p = clinicPrompt(c);
      expect(p).toContain(c.lang === "en" ? NO_HEALTH_QUESTIONS_EN : NO_HEALTH_QUESTIONS_ES);
      expect(p).not.toMatch(/^1\. Ask what they need\./m);
      if (c.rep && c.sales) expect(salesPromptEn(c)).toContain("never ask anyone about symptoms");
    }
  });
  it("the rule says book by the kind of visit, decline kindly, and never note what they say", () => {
    expect(NO_HEALTH_QUESTIONS_EN).toMatch(/never ask about symptoms/);
    expect(NO_HEALTH_QUESTIONS_EN).toMatch(/kind of visit only/);
    expect(NO_HEALTH_QUESTIONS_EN).toMatch(/Never put symptoms or health details into a booking, a ticket or a note/);
    expect(NO_HEALTH_QUESTIONS_ES).toMatch(/nunca preguntas por síntomas/);
    expect(NO_HEALTH_QUESTIONS_ES).toMatch(/Nunca pongas síntomas ni datos de salud/);
  });
});
