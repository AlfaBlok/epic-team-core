import { describe, expect, it } from "vitest";
import { ROLE_LINE, STILL_WITH_ME_RULE, teamRoster, voiceInstructions } from "../src/voice/voice.js";
import { ELEVEN_TURN_TIMEOUT_S, ELEVEN_CHECK_IN_S, agentBody } from "../src/voice/elevenAgent.js";
import { briefingInstructions } from "../src/voice/briefing.js";
import { STRATEGY_GREETING, strategyInstructions } from "../src/voice/teamStrategy.js";
import { spanishGreeting } from "../src/voice/spanish.js";

// His calls of 27 Nov: every call says plainly who it is and who else is on the team (the desk call had called itself
// "the voice line"), and the voice speaks up within seconds when he goes quiet or his microphone stops.
describe("a call says who is who, and checks in when he goes quiet", () => {
  it("the roster names exactly two people per app, the Team desk manager and the objective manager (vn_812a5e3d)", () => {
    const r = teamRoster("Acme Social", "Acme Team");
    for (const name of ["Team desk manager", "objective's manager", "a campaign is an objective"]) expect(r).toContain(name);
    expect(r.split("\n").filter((l) => l.startsWith("- "))).toHaveLength(2);
    for (const gone of ["Acme Social partner", "launch strategist", "Team desk line", "OKR partner"]) expect(r).not.toContain(gone);
    expect(r).toMatch(/In your first reply on this call.*who you are and who the other is/);
    expect(ROLE_LINE).toMatch(/^I'm your Team desk line\./);
    expect(voiceInstructions()).toMatch(/You are the Team desk line .*never call yourself the voice line/);
  });

  it("the check-in: once per silence, in English and Spanish, said by the page after 5 s (his note: 5 sec enough); the agent's own wake-up at its longest, a repeat skipped", () => {
    expect(STILL_WITH_ME_RULE).toMatch(/"Are you still with me\?".*"¿Sigues conmigo\?".*once/);
    expect(STILL_WITH_ME_RULE).toMatch(/microphone stopped.*"I can't hear you any more\. Are you still with me\?"/);
    expect(agentBody("p", "hi", []).conversation_config.turn).toEqual({ turn_timeout: ELEVEN_TURN_TIMEOUT_S, turn_eagerness: "patient" });
    expect(ELEVEN_TURN_TIMEOUT_S).toBe(30);
    expect(ELEVEN_CHECK_IN_S).toBe(5);
    expect(STILL_WITH_ME_RULE).toMatch(/say nothing at all \(call skip_turn when you have it\)\. Never say it twice in one silence/);
    expect(agentBody("p", "hi", []).conversation_config.agent.prompt.tools.map((t: any) => t.name)).toEqual(["end_call", "skip_turn"]);
    expect(briefingInstructions()).not.toMatch(/never ask whether he is still there/);
  });

  it("the strategy call names itself and its objective, one role, never re-asks what is settled, and passes quietly", () => {
    expect(STRATEGY_GREETING()).toMatch(/launch strategist here, on the Launch .+ objective\. Where do you want to pick up\?$/);
    expect(STRATEGY_GREETING()).not.toMatch(/who buys first/i);
    expect(spanishGreeting(STRATEGY_GREETING())).toMatch(/^Hola .+, aquí tu estratega de lanzamiento de .+, en el objetivo Launch .+\. ¿Por dónde seguimos\?$/);
    const ins = strategyInstructions();
    expect(ins).toMatch(/one role, said plainly.*Never say you wear two hats/);
    expect(ins).toMatch(/Settled is settled/);
    expect(ins).toMatch(/Pass it quietly as he says it: no read-back, no "Pass it\?"/);
    expect(ins).not.toMatch(/on his yes call relay_to_desk/);
    expect(ins).toMatch(/never announce it \("Passed", "That's passed"/);
  });
});
