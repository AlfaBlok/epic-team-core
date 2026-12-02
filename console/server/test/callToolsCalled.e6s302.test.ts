import { describe, expect, it } from "vitest";
import { agentBody, ELEVEN_AGENT_NAME, ELEVEN_LLM, OBJECTIVE_AGENT_NAME } from "../src/voice/elevenAgent.js";
import { PACE_FIRST, TOOL_CALL_RULE } from "../src/voice/voice.js";

// his call_e3dcf74d (vn_679fe4f9): the House manager said its tools aloud instead of calling them
describe("his call agents call their tools, never say them", () => {
  it("his own call agents think with the LLM set in the console, never the account's default", () => {
    for (const name of [ELEVEN_AGENT_NAME, OBJECTIVE_AGENT_NAME, `${ELEVEN_AGENT_NAME} · Español`, `${OBJECTIVE_AGENT_NAME} · Español`])
      expect((agentBody("p", "hi", [], name).conversation_config.agent.prompt as { llm?: string }).llm).toBe(ELEVEN_LLM);
  });
  it("a clinic's line keeps its own model", () => {
    expect((agentBody("p", "hi", [], "Recepcionista · Harbour Dental").conversation_config.agent.prompt as { llm?: string }).llm).toBeUndefined();
  });
  it("every call opens with the rule: call the tool first, never say it, never claim it done without it", () => {
    expect(PACE_FIRST).toContain(TOOL_CALL_RULE);
    expect(TOOL_CALL_RULE).toMatch(/call it first, then speak from its answer: never answer from memory instead/);
    expect(TOOL_CALL_RULE).toMatch(/never say a tool's name or write a tool as words or tags/);
    expect(TOOL_CALL_RULE).toMatch(/Never say something is passed, filed, switched, written or done unless a tool you called said so/);
  });
});
