import { describe, expect, it } from "vitest";
import type { ScorecardNode } from "@/api/pursuit-types";
import { appObjectives } from "@/components/campaignHome";

// an app's sidebar is the config repo's objectives marked for it (docs/pursuits.json `apps`), never its old campaign spines.
const node = (id: string, extra: Partial<ScorecardNode> = {}): ScorecardNode => ({ id, kind: "pursuit", name: id, greens: 0, total: 1, spines: [], children: [], rows: [], ...extra });

describe("appObjectives", () => {
  it("keeps only the objectives marked for the app, in his order", () => {
    const nodes = [node("house"), node("launch-a", { apps: ["social"] }), node("launch-b", { apps: ["social"] })];
    expect(appObjectives(nodes, "social").map((n) => n.id)).toEqual(["launch-a", "launch-b"]);
  });
  it("leaves out parked and folded objectives and epics", () => {
    const nodes = [node("a", { apps: ["social"], parked: true }), node("b", { apps: ["social"], foldedInto: "c" }), node("e", { kind: "epic", apps: ["social"] })];
    expect(appObjectives(nodes, "social")).toEqual([]);
  });
  it("is empty when the config names none, so a workspace keeps its campaigns", () => {
    expect(appObjectives([node("x")], "social")).toEqual([]);
    expect(appObjectives(undefined, "social")).toEqual([]);
  });
});
