import { describe, expect, it } from "vitest";
import { parsePursuits } from "../src/pursuits.js";
import { buildScorecards } from "../src/scorecards.js";

// His note e-a731f3 (3 Dec): objective zero is "the umbrella objective, which is like keeping all the other
// objectives in, in harmony". `"umbrella": true` on it in docs/pursuits.json reaches the scorecards, so the objectives
// screen draws it above the numbered list.
describe("the umbrella objective", () => {
  it("parsePursuits carries `umbrella: true` and nothing else", () => {
    const doc = parsePursuits(JSON.stringify({ version: 1, pursuits: [
      { id: "zero", name: "Kernel: Keep clear priorities", greenWhen: "x", lines: [], umbrella: true },
      { id: "b", name: "B: Do b", greenWhen: "x", lines: [], umbrella: "yes" },
    ] }));
    expect(doc.pursuits.map((p) => p.umbrella)).toEqual([true, undefined]);
  });
  it("the scorecard node says it", () => {
    const p = { id: "zero", name: "Kernel: Keep clear priorities", greenWhen: "x", state: "unknown" as const, greens: 0, total: 0, lines: [], totems: [], motion: "unknown" as const, rank: 1, parked: false, epics: [] };
    const body = buildScorecards({ staleDays: 3, pursuits: [{ ...p, umbrella: true }, { ...p, id: "b", rank: 2 }] } as never, () => undefined);
    expect(body.nodes.map((n) => n.umbrella)).toEqual([true, undefined]);
  });
});
