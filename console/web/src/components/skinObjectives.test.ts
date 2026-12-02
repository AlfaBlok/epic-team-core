// the owner: "You're still mixing marketing and non-marketing": each app's objectives pages list
// the same objectives as its sidebar, never every one in the file.
import { describe, expect, it } from "vitest";
import type { ScorecardNode } from "@/api/pursuit-types";
import { skinObjectives } from "@/components/goalRing";

const n = (id: string, x: Partial<ScorecardNode> = {}) => ({ id, kind: "pursuit", ...x }) as unknown as ScorecardNode;
const nodes = [n("build"), n("build2", { apps: ["console"] }), n("market", { apps: ["social"] }), n("parked", { parked: true } as Partial<ScorecardNode>)];

describe("skinObjectives", () => {
  it("gives the console skin its build objectives only", () => {
    expect(skinObjectives(nodes, "console").map((x) => x.id)).toEqual(["build", "build2"]);
  });
  it("gives the social skin the ones its config names for it", () => {
    expect(skinObjectives(nodes, "social").map((x) => x.id)).toEqual(["market"]);
  });
  it("keeps every live one for a world whose config names none for the skin", () => {
    expect(skinObjectives([n("a"), n("b", { parked: true } as Partial<ScorecardNode>)], "social").map((x) => x.id)).toEqual(["a"]);
  });
});
