import { describe, expect, it } from "vitest";
import { liteScorecards } from "../src/scorecardsLite.js";

const node = (id: string, children: unknown[] = []) => ({
  id,
  kind: "pursuit",
  name: `Goal ${id}`,
  rank: 1,
  milestoneId: `ms_${id}`,
  spines: [`home-repo:docs/spines/${id}.md`],
  idle: { idle: false },
  teams: [{ persona: "long persona text" }],
  unplaced: [{ title: "a ticket no key result holds" }],
  keyResults: [
    {
      label: "KR one",
      state: "amber",
      kind: "check",
      note: "kept",
      parts: { plan: { how: "long plan" } },
      from: { said: "his words" },
      evidence: { what: "x" },
      work: [{ kind: "ticket", status: "ready", state: "amber", code: "E901-S1", title: "a long title", path: "docs/spines/x.md", repo: "home-repo" }],
    },
  ],
  rows: [{ label: "row", state: "green", kind: "done-means", note: "n", work: [{ kind: "ticket", status: "done", title: "t" }] }],
  children,
});

describe("GET /api/scorecards?view=lite", () => {
  const body = {
    nodes: [node("a", [node("b", [node("c")])])],
    spineInfo: { "home-repo:docs/spines/a.md": { repo: "home-repo", path: "docs/spines/a.md", code: "E901", title: "A", doneMeans: { done: 1, total: 2 }, boxes: [{ id: "1", text: "box", done: false }], codes: ["E901-S1"], queue: [{ code: "E901-S1" }] } },
    retired: ["ms_x"],
  } as never;
  const lite = liteScorecards(body) as unknown as { nodes: Record<string, any>[]; spineInfo: Record<string, any>; retired: string[] };

  it("keeps what the sidebar and the goal filter read", () => {
    const a = lite.nodes[0];
    expect([a.id, a.name, a.rank, a.milestoneId, a.spines, a.idle]).toEqual(["a", "Goal a", 1, "ms_a", ["home-repo:docs/spines/a.md"], { idle: false }]);
    expect(a.keyResults[0]).toMatchObject({ label: "KR one", state: "amber", kind: "check", note: "kept" });
    expect(a.keyResults[0].work).toEqual([{ kind: "ticket", status: "ready", state: "amber" }]);
    expect(a.rows[0].work).toEqual([{ kind: "ticket", status: "done" }]);
    // the subtree keeps every id, spine and milestone (where a card belongs)
    expect(a.children[0].id).toBe("b");
    expect(a.children[0].children[0].milestoneId).toBe("ms_c");
    expect(lite.spineInfo["home-repo:docs/spines/a.md"]).toMatchObject({ codes: ["E901-S1"], queue: [], boxes: [], title: "A" });
    expect(lite.retired).toEqual(["ms_x"]);
  });

  it("leaves out the teams, plans, sources, work titles and nested tables", () => {
    const a = lite.nodes[0];
    expect(a.teams).toBeUndefined();
    expect(a.unplaced).toBeUndefined();
    expect(a.keyResults[0].parts).toBeUndefined();
    expect(a.keyResults[0].from).toBeUndefined();
    expect(a.keyResults[0].evidence).toBeUndefined();
    expect(a.children[0].rows).toEqual([]);
    expect(a.children[0].keyResults).toEqual([]);
    expect(lite.spineInfo["home-repo:docs/spines/a.md"].boxes).toEqual([]);
    expect(JSON.stringify(lite).length).toBeLessThan(JSON.stringify(body).length / 2);
  });

  it("never changes the whole answer it was made from", () => {
    expect((body as any).nodes[0].teams).toHaveLength(1);
    expect((body as any).nodes[0].children[0].rows).toHaveLength(1);
  });
});
