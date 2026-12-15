import { describe, expect, it } from "vitest";
import { agentBody, ELEVEN_SPEED, ELEVEN_TURN_EAGERNESS, SKIP_TURN_WHEN } from "../src/voice/elevenAgent.js";
import { clinicAgentBody } from "../src/clinicDemo.js";
import { ANSWER_RULE, CALL_FLOW_RULE, PACE_FIRST, PACE_RULE, STILL_WITH_ME_RULE, voiceInstructions } from "../src/voice/voice.js";
import { boardOpening, campaignOpening, HELD } from "../src/voice/prepared.js";

/**
 * His call call_edd801b7 (29 Nov 05:07Z, 40 min): "you are going too fast ... you are jumping into a speech" and
 * "when I go on a long thing ... you never reply to it, even if I end up with a question mark". ElevenLabs' own record of
 * that call: 133 of the voice's 163 turns were "..." (silence), 16 of his 20 long questions among them; the greeting read
 * the whole board out before he said a word.
 */
describe("calls slow down, let him finish and answer his long questions", () => {
  it("every desk call voice speaks a little slower and waits for the end of his thought", () => {
    for (const lang of ["en", "es", "ca"] as const) {
      const b = agentBody("p", "hi", [], "Desk", ["t"], lang);
      expect((b.conversation_config.tts as { speed?: number }).speed).toBe(ELEVEN_SPEED);
      expect(b.conversation_config.turn.turn_eagerness).toBe(ELEVEN_TURN_EAGERNESS);
    }
    expect(ELEVEN_SPEED).toBeLessThan(1);
    expect(ELEVEN_SPEED).toBeGreaterThanOrEqual(0.7);
    expect(ELEVEN_TURN_EAGERNESS).toBe("patient");
  });

  it("the clinic line keeps ElevenLabs' own pace (his words are about his own calls)", () => {
    const b = clinicAgentBody({ voiceId: "v", lang: "en" })("p", "hi", []);
    expect((b.conversation_config.tts as { speed?: number }).speed).toBeUndefined();
    expect((b.conversation_config.turn as { turn_eagerness?: string }).turn_eagerness).toBeUndefined();
  });

  it("his words always get a reply: silence only after the clock's check-in, never after he spoke", () => {
    expect(CALL_FLOW_RULE.split("\n")[1]).toBe(`- ${ANSWER_RULE}`);
    expect(PACE_FIRST.split("\n")[1]).toBe(PACE_RULE); // still first; the tool rule comes after it
    expect(ANSWER_RULE).toMatch(/the first thing you say answers that question/);
    expect(ANSWER_RULE).toMatch(/Never answer his words with silence or '\.\.\.'/);
    expect(PACE_RULE).toMatch(/one or two short sentences, then stop and let him talk/);
    expect(STILL_WITH_ME_RULE).toMatch(/after anything he said, you always reply/);
    expect(SKIP_TURN_WHEN).toMatch(/^Only when the call clock wakes you/);
    expect(SKIP_TURN_WHEN).toMatch(/Never after he spoke/);
    expect(CALL_FLOW_RULE).not.toMatch(/A pause is not the end of his thought/);
    expect(voiceInstructions()).not.toMatch(/let him finish it all before you say anything/);
  });

  it("a prepared call greets in two short sentences and holds the status back until he asks", () => {
    const b = boardOpening([{ name: "House: Buy a house", light: "red" }, { name: "Acme: Launch Acme", light: "green" }], "Team desk manager", "Marcus");
    const [say, held] = b.split(HELD);
    // his vn_edf2a6fd, 15 Dec: the second sentence names his number one, still two short sentences
    expect(say).toMatch(/^Hi \w+, Marcus here, your Team desk manager\. Your number one right now is House: Buy a house: start there, or what's on your mind\?$/);
    expect(held).toContain("He has 2 live objectives, 1 green. His top 2, in his order: House: Buy a house and Acme: Launch Acme; red among them: House: Buy a house");
    const c = campaignOpening("Acme testers", ["Status: 3 testers.", "Next action: mail the 16."]);
    expect(c.split(HELD)[0]).toMatch(/^Hi \w+, the Acme testers manager here\. What's on your mind\?$/);
  });
});
