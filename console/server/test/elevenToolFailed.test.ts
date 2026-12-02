import { describe, expect, it } from "vitest";
import { elevenTranscript } from "../src/voice/elevenAgent.js";

// a tool that failed on a call stays on its transcript with its answer, so it is counted and fixed.
describe("a failed tool on the read-back transcript", () => {
  it("keeps the failure's answer and leaves a tool that worked as a plain call line", async () => {
    const t = 1_800_000_000;
    const conv = {
      transcript: [
        { role: "user", message: "Add a key result" },
        { role: "agent", message: "", tool_calls: [{ tool_name: "propose_objective_change" }], tool_results: [{ tool_name: "propose_objective_change", result_value: "Not possible as said: the key result has words he did not say (drawn)." }] },
        { role: "agent", message: "", tool_calls: [{ tool_name: "lookup" }], tool_results: [{ tool_name: "lookup", result_value: "5 of 8 green" }] },
        { role: "agent", message: "", tool_calls: [{ tool_name: "relay_to_desk" }], tool_results: [{ tool_name: "relay_to_desk", is_error: true, result_value: "timeout" }] },
      ],
    };
    const f = (async (url: string) => {
      const body = url.includes("?agent_id=") ? { conversations: [{ conversation_id: "conv_1", start_time_unix_secs: t }] } : conv;
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    const r = await elevenTranscript("k", "agent_1", new Date(t * 1000).toISOString(), f);
    const tools = r!.lines.filter((l) => l.who === "tool").map((l) => l.text);
    expect(tools).toEqual([
      "called propose_objective_change",
      "propose_objective_change failed: Not possible as said: the key result has words he did not say (drawn).",
      "called lookup",
      "called relay_to_desk",
      "relay_to_desk failed: timeout",
    ]);
  });
});
