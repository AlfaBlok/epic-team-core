import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { CALL_TEXT_NOTICE, CLINIC_KEEP_DAYS, CLINIC_PRIVACY, CLINIC_RETENTION_DAYS, clinicAgentBody, clinicGreeting, ensureClinicTables, keepDaysOf, sweepCallText, type Clinic, clinicPrompt, loadClinics, NO_HEALTH_QUESTIONS_EN, NO_HEALTH_QUESTIONS_ES, noHealthQuestionsEn, salesPromptEn } from "../src/clinicDemo.js";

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
      // a non-dental workspace books by its own kinds of visit; the no-health rule itself is the same
      expect(p).toContain(c.lang === "en" ? noHealthQuestionsEn(c) : NO_HEALTH_QUESTIONS_ES);
      if (c.lang === "en") expect(p).toContain("Rule number three: you never ask about symptoms, pain, health conditions, medicines or medical history");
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

// Legal clearance rows 13 and 14: a patient hears who keeps the call text, and that text is deleted after the clinic's period.
describe("Legal clearance: greeting says who keeps the call text, and the text is deleted after the clinic's period", () => {
  const real = (lang: "en" | "es" | "ca"): Clinic => ({ slug: `real-${lang}`, clinic: "Example Dental", city: "Springfield", receptionist: "Sam", hours: {}, services: [], lang });
  it("a real clinic's first words say she is an AI and that the clinic keeps a written note, in its language", () => {
    for (const lang of ["en", "es", "ca"] as const) {
      const g = clinicGreeting(real(lang));
      expect(g).toContain(CALL_TEXT_NOTICE[lang]);
      expect(g).toMatch(lang === "en" ? /AI receptionist/ : /intel·ligència artificial|inteligencia artificial/);
    }
  });
  it("the period is the clinic's, 30 days by default, held between 1 and 365", () => {
    expect(CLINIC_KEEP_DAYS).toBe(30);
    expect(keepDaysOf(undefined)).toBe(30);
    expect(keepDaysOf({ ...real("en"), keepDays: 14 })).toBe(14);
    expect(keepDaysOf({ ...real("en"), keepDays: 0 })).toBe(1);
    expect(keepDaysOf({ ...real("en"), keepDays: 9999 })).toBe(365);
  });
  it("the sweep deletes a call's text past its clinic's period and keeps the call and newer text", () => {
    const db = new Database(":memory:");
    ensureClinicTables(db as any);
    const now = Date.parse("2026-12-02T12:00:00Z");
    const day = 86_400_000;
    const add = (id: string, slug: string, ageDays: number) =>
      db.prepare("INSERT INTO clinic_calls (id, slug, started_at, visitor, ended_at, transcript) VALUES (?, ?, ?, 'v', ?, ?)").run(id, slug, new Date(now - ageDays * day).toISOString(), new Date(now - ageDays * day + 60_000).toISOString(), '[{"who":"caller","text":"hi"}]');
    add("old", "a", 31);
    add("new", "a", 29);
    add("short", "b", 8);
    add("short-new", "b", 6);
    const clinics = new Map<string, Clinic>([["b", { ...real("en"), slug: "b", keepDays: 7 }]]);
    expect(sweepCallText(db as any, clinics, now)).toBe(2);
    const t = Object.fromEntries((db.prepare("SELECT id, transcript FROM clinic_calls").all() as { id: string; transcript: string | null }[]).map((r) => [r.id, r.transcript]));
    expect(t).toEqual({ old: null, new: '[{"who":"caller","text":"hi"}]', short: null, "short-new": '[{"who":"caller","text":"hi"}]' });
    expect(sweepCallText(db as any, clinics, now)).toBe(0);
  });
});
