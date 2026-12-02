import { describe, expect, it } from "vitest";
import { objectiveCards, objectiveLines, objectivesBlock, objectivesOneLine } from "../src/objectives.js";
import { objectivesContext } from "../src/desk/hisObjectives.js";
import { socialProduct } from "../src/identity.js";

// the owner (call_f3a09246): "we agreed on twelve yesterday. How is it twenty?". The objectives the config repo gives only
// to the social app (apps ["social"]) are that app's board: the desk, the voice and every wake count his console board
// only, the same set as its sidebar.
const node = (id: string, rank: number, apps?: string[]) => ({ id, kind: "pursuit", name: id, rank, headline: `H ${id}`, greens: 0, total: 1, keyResults: [{ label: `KR ${id}`, state: "red" }], ...(apps ? { apps } : {}) });
const input = {
  nodes: [node("house", 1), node("app", 2, ["console"]), node("app-launch", 3, ["social"]), node("memory", 4, ["console"]), node("van-marketing", 5, ["social"]), node("both", 6, ["console", "social"])],
};

describe("his console board count", () => {
  it("leaves out an objective only another app holds, his order and numbering kept", () => {
    const l = objectiveLines(input);
    expect(l.map((x) => x.id)).toEqual(["house", "app", "memory", "both"]);
    expect(l.map((x) => x.rank)).toEqual([1, 2, 3, 4]);
  });
  it("the voice's cards and the one line count the same four", () => {
    expect(objectiveCards(input).length).toBe(4);
    expect(objectivesOneLine(input)).not.toContain("H app-launch");
  });
  it("the wake block names the social app's ones once, as not counted", () => {
    const b = objectivesBlock(input);
    expect(b).toContain("4. ");
    expect(b).not.toContain("5. ");
    expect(b).toContain(`On ${socialProduct()}'s board, not his console board and not counted here: H app-launch · H van-marketing`);
  });
  it("the desk says his 4 objectives", () => {
    expect(objectivesContext({ refreshedAt: "2026-11-29T17:00Z", objectives: [] }, input, Date.parse("2026-11-29T18:00Z"), "hi")).toContain("His 4 objectives");
  });
  it("the marketing call still reads every live one; a social board reads its own", () => {
    expect(objectiveCards(input, undefined, "all").length).toBe(6);
    expect(objectiveLines(input, undefined, "social").map((x) => x.id)).toEqual(["app-launch", "van-marketing", "both"]);
  });
});
