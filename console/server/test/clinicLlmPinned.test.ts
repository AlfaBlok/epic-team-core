import { describe, expect, it } from "vitest";
import type { Clinic } from "../src/clinicDemo.js";
import { ELEVEN_LLM } from "../src/voice/elevenAgent.js";
import { clinicAgentSpec, specBody } from "../src/voiceAgentMaker.js";

// every clinic voice thinks with the model the routine tool test checks, set in our code,
// never the account's default (a default change would put an untested model on a patient's line).
const clinic: Clinic = {
  slug: "north",
  clinic: "North Dental",
  city: "Springfield",
  madeUp: true,
  receptionist: "Sam",
  lang: "en",
  hours: { lunes: ["09:00-17:00"] },
  services: [{ name: "Check-up", price: "50 euros", minutes: 30 }],
};

describe("clinic voices pin their LLM", () => {
  it("the receptionist, in English and Spanish, is made with ELEVEN_LLM", () => {
    for (const c of [clinic, { ...clinic, lang: "es" as const }]) {
      const b: any = specBody(clinicAgentSpec(c));
      expect(b.conversation_config.agent.prompt.llm).toBe(ELEVEN_LLM);
    }
  });
});
