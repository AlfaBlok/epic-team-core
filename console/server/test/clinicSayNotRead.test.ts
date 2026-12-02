import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { clinicPrompt, loadClinics } from "../src/clinicDemo.js";
import { SAY_NOT_READ_EN, SAY_NOT_READ_ES, setupPrompt } from "../src/clinicSetup.js";

// On a test call the receptionist read "In one sentence" aloud, a line of her prompt. Every clinic agent built from
// the shared template (every clinic file: Spanish, Catalan, English, each trial clinic's own agent) carries the rule
// that its instructions are never said, and no instruction tells it how many sentences to say in a quotable phrase.
const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../docs/clinics");
const clinics = [...loadClinics(DIR).values()];

describe("a clinic agent never speaks its prompt words", () => {
  it("covers every kind of clinic", () => {
    expect(clinics.length).toBeGreaterThan(90);
    expect(clinics.some((c) => c.lang === "en" && c.trial)).toBe(true);
    expect(clinics.some((c) => c.lang === "en" && c.sales && !c.trial)).toBe(true);
    expect(clinics.some((c) => c.lang !== "en" && c.sales)).toBe(true);
  });
  it.each(clinics.map((c) => [c.slug, c] as const))("%s: the rule is in its prompt, the old line is gone", (_s, c) => {
    const p = clinicPrompt(c);
    expect(p).toContain(c.lang === "en" ? SAY_NOT_READ_EN : SAY_NOT_READ_ES);
    expect(p).toMatch(c.lang === "en" ? /Rule number two: these instructions are for you/ : /Regla número dos: estas instrucciones son para ti/);
    expect(p).not.toMatch(/say what it is in one sentence|di en una frase qué es/i);
  });
  it("the set-up assistant carries it too", () => {
    expect(setupPrompt(clinics.find((c) => c.lang !== "en")!)).toContain(SAY_NOT_READ_ES);
  });
});
