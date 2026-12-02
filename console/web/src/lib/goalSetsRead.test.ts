import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/api";
import { listGoalSets } from "@/lib/goalSetsRead";

afterEach(() => vi.restoreAllMocks());

describe("the one objectives read", () => {
  it("a workspace refused its objectives (403 world_scope) reads an empty list; any other failure stays an error", async () => {
    vi.spyOn(api, "listScorecards").mockRejectedValueOnce(Object.assign(new Error("not here"), { status: 403, code: "world_scope" }));
    expect((await listGoalSets()).nodes).toEqual([]);
    vi.spyOn(api, "listScorecards").mockRejectedValueOnce(Object.assign(new Error("timeout"), { status: 504 }));
    await expect(listGoalSets()).rejects.toThrow("timeout");
  });
  it("every reader of the shared scorecards key opens it with listGoalSets (the first opener's fetcher serves every reader)", () => {
    const root = path.resolve(__dirname, "..");
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)) files.push(p);
      }
    };
    walk(root);
    const raw = files.filter((f) => /"sb:scorecards",(?!\s*listGoalSets\b)/.test(fs.readFileSync(f, "utf8")));
    expect(raw.map((f) => path.relative(root, f))).toEqual([]);
  });
});
