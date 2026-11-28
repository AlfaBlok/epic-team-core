import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { agentBody, ELEVEN_MAX_CALL_S } from "../src/voice/elevenAgent.js";
import { callVoices, readManagers, readManagerVoice, readPlainVoice, voiceOf } from "../src/voice/managers.js";
import { managerAgenda, objectiveOpening } from "../src/voice/prepared.js";
import { spanishGreeting } from "../src/voice/spanish.js";
import { isDesk } from "../src/voice/switchTo.js";
import { CALL_MAX_MIN, RESUME_ES, resumeBlock } from "../src/voice/voice.js";

// 28 Nov, his calls of 28 Nov afternoon.
const home = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "e84s82-"));
  fs.mkdirSync(path.join(d, "docs/personas"), { recursive: true });
  fs.writeFileSync(
    path.join(d, "docs/personas/managers.json"),
    JSON.stringify({
      managerVoice: "JBFqnCBsd6RMkjVDRZzb",
      plainVoiceEs: "EXAVITQu4vr4xnSDxMaL",
      managers: [
        { id: "marcus", name: "Marcus", role: "board", voice: "nPczCjzI2devNBz1zQrb", face: "docs/personas/face-marcus.webp" },
        { id: "leo", name: "Leo", role: "campaign", objective: "launch", voice: "IKne3meq5aSn9XLyUdCD", voiceEs: "AAAAAAAAAAAAAAAAAAAA", face: "docs/personas/face-leo.webp" },
      ],
    }),
  );
  return d;
};

describe("every Spanish call speaks in the voice of who answers (call_d70ea6cf: 'te llamas Leo, pero tienes voz de mujer')", () => {
  it("a manager's Spanish voice is its own: its Spanish one when it has one, else the same person's", () => {
    const d = home();
    const [marcus, leo] = readManagers(d);
    expect(voiceOf(leo, "en")).toBe("IKne3meq5aSn9XLyUdCD");
    expect(voiceOf(leo, "es")).toBe("AAAAAAAAAAAAAAAAAAAA");
    expect(voiceOf(marcus, "es")).toBe("nPczCjzI2devNBz1zQrb");
    expect(callVoices(readManagers(d), readManagerVoice(d, "es"), "es").find((v) => v.label === "Leo")?.voice_id).toBe("AAAAAAAAAAAAAAAAAAAA");
  });
  it("a call with no person speaks Spanish in the plain voice, English in the agent's own", () => {
    const d = home();
    expect(readPlainVoice(d, "es")).toBe("EXAVITQu4vr4xnSDxMaL");
    expect(readPlainVoice(d, "en")).toBeUndefined();
  });
  it("the Spanish agent can switch voices on the same line too, and a call lasts 45 minutes", () => {
    const es = agentBody("p", "f", [], "A", [], "es", [{ label: "Leo", voice_id: "IKne3meq5aSn9XLyUdCD", description: "Leo" }]);
    expect((es.conversation_config.tts as { supported_voices?: unknown[] }).supported_voices).toHaveLength(1);
    expect(es.conversation_config.conversation.max_duration_seconds).toBe(ELEVEN_MAX_CALL_S);
    expect(ELEVEN_MAX_CALL_S).toBe(CALL_MAX_MIN * 60);
    expect(CALL_MAX_MIN).toBe(45);
  });
});

describe("the manager leads: what is ready first, then the big things (call_d70ea6cf)", () => {
  const card = { id: "launch", name: "Acme: Launch Acme", light: "red", krs: "2 of 20 key results green", stands: "", keyResults: [{ label: "Testers", state: "red", value: "0", target: "5" }, { label: "Site live", state: "red", tickets: ["E907-S3"] }] } as any;
  const onboarding = "## Research (phase 2)\nRivals: x at 20\n## The pitch (phase 3), slide by slide\n1. What we found: y";
  it("research and pitch lead, then his inbox questions, then the red key result nothing moves; never more than five", () => {
    const a = managerAgenda(card, { onboarding, asks: ["Question: Keep 49 a month?", "Card to review: the plan"], open: ["Who is the buyer?"] });
    expect(a[0]).toMatch(/^The research, ready for him/);
    expect(a[1]).toMatch(/^The one-week pitch, ready for him/);
    expect(a[2]).toMatch(/Waiting on him in his inbox.*Keep 49 a month/);
    expect(a.length).toBeLessThanOrEqual(5);
  });
  it("the first line says who, whose manager, and what is ready; in Spanish too", () => {
    const en = objectiveOpening(card, { person: "Leo", onboarding });
    expect(en).toMatch(/^Hi \w+, Leo here, the manager of Acme: Launch Acme\. Ready for you today: the research and the one-week pitch\./);
    expect(spanishGreeting(en)).toMatch(/^Hola \w+, soy Leo, el manager del objetivo Acme: Launch Acme\. Hoy tengo listo para ti el research y el pitch de la semana\./);
  });
});

describe("a reconnect picks up the exact topic (call_57ef3a95 went back to a summary)", () => {
  it("the new call reads the cut call's last lines and is told no summary, no greeting", () => {
    const b = resumeBlock({ reason: "limit", lines: [{ who: "owner", text: "EpicTeam a 49 y un precio único" }, { who: "voice", text: "¿Te vale así, o lo cambias?" }] });
    expect(b).toMatch(/No greeting, no summary of where we stand/);
    expect(b).toContain("EpicTeam a 49 y un precio único");
    expect(b).toContain("You: ¿Te vale así, o lo cambias?");
    expect(RESUME_ES.limit).toMatch(/^La llamada ha llegado a su límite/);
  });
});

describe("every call hands him to the Team desk (call_f00697ec: 'Me puedes pasar con el Team Desk')", () => {
  it("the desk in any words is the Team desk partner", () => {
    for (const w of ["desk", "Team desk", "the team desk please", "pásame con el Team Desk"]) expect(isDesk(w)).toBe(true);
    expect(isDesk("Launch EpicTeam")).toBe(false);
  });
});
