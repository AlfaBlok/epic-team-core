import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { EditInput } from "../src/inbox/spineWrite.js";
import { epicStateFromLog, fillWhereWeAre, writeEpicState } from "../src/tickets/fillFromLog.js";

/**
 * The last two records of a finish (the owner's "Yes: fill the last two records from it" on one record of a finish): the
 * epic's state and the objective's where we are come from the run's one work log row. Replay case F72 ("A finished run
 * left its epic state and where we are to its worker") in docs/blueprint/replay/cases.json: written red first.
 */
const HOME = path.resolve(__dirname, "../../../..");
const row = (p: Partial<Parameters<typeof epicStateFromLog>[0]> = {}) => ({
  runId: "run_new",
  code: "OX-S1",
  at: "2026-12-14T21:00:00.000Z",
  outcome: "progressed",
  done: "OX-S1 shortlist live",
  made: ["https://example.com/laptops"],
  needsHim: null,
  failed: false,
  ...p,
});
const SPINE = ["# OX", "", "## Current State", "", "Phase: build", "Last attempted: 2026-12-13 OX-S0 by run_old", "Result: started", "Next action: OX-S1", "", "## Tickets", ""].join("\n");

function fakeWriter(dir: string) {
  const commits: string[] = [];
  return {
    commits,
    writer: {
      edit: async (o: EditInput) => {
        const file = path.join(dir, o.path);
        const r = o.edit(fs.readFileSync(file, "utf8"));
        if ("skip" in r) return { status: "skipped" as const, reason: r.skip, path: o.path };
        if (r.text === fs.readFileSync(file, "utf8")) return { status: "written" as const, path: o.path };
        fs.writeFileSync(file, r.text);
        commits.push(r.msg);
        return { status: "written" as const, sha: "abc1234", path: o.path };
      },
    },
  };
}

describe("the last two records of a finish come from its work log row", () => {
  it("F72: a finished run's epic state is filled from its row: Last attempted and Result, once, never over its worker's own", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fill-"));
    fs.mkdirSync(path.join(dir, "docs/spines"), { recursive: true });
    fs.writeFileSync(path.join(dir, "docs/spines/ox.md"), SPINE);
    const { writer, commits } = fakeWriter(dir);
    const w = await writeEpicState({ writer, dir, path: "docs/spines/ox.md" }, row());
    expect(w.status).toBe("written");
    const text = fs.readFileSync(path.join(dir, "docs/spines/ox.md"), "utf8");
    expect(text).toContain("Last attempted: 2026-12-14T21:00Z OX-S1 by its worker (run_new), from its work log row");
    expect(text).toContain("Result: progressed: shortlist live ; made: https://example.com/laptops");
    expect(text).toContain("Next action: OX-S1"); // the rest of the state is left as it was
    expect(commits).toHaveLength(1);
    // a second fill for the same run, or one whose worker wrote the state itself, changes nothing
    await writeEpicState({ writer, dir, path: "docs/spines/ox.md" }, row());
    expect(commits).toHaveLength(1);
    // a failed row fills nothing
    expect((await writeEpicState({ writer, dir, path: "docs/spines/ox.md" }, row({ runId: "run_f", failed: true, outcome: "failed" }))).status).toBe("skipped");
    expect(commits).toHaveLength(1);
  });

  it("F72: the objective's where we are gets the run's What changed line, keeps its answer and questions, and is filled once", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "where-"));
    fs.mkdirSync(path.join(root, "docs/scorecards"), { recursive: true });
    fs.writeFileSync(path.join(root, "docs/pursuits.json"), JSON.stringify({ pursuits: [{ id: "obj-a", name: "Obj A" }] }));
    const page = path.join(root, "docs/scorecards/obj-a.md");
    fs.writeFileSync(page, "# Where we are: Obj A\n\nRewritten 2026-12-14T10:00Z by run_old for OX-S0. x\n\n## The answer now\n\nTwo of three green.\n\n## Open questions\n\n- Which one next?\n\n## What changed\n\n- 2026-12-14 OX-S0: started\n");
    const o = { home: HOME, root, objective: "obj-a", noCommit: true };
    expect(await fillWhereWeAre(o, row())).toMatchObject({ ok: true, objective: "obj-a" });
    const text = fs.readFileSync(page, "utf8");
    expect(text).toMatch(/Rewritten \S+ by run_new for OX-S1\./);
    expect(text).toContain("Two of three green.");
    expect(text).toContain("- Which one next?");
    expect(text).toMatch(/- \d{4}-\d{2}-\d{2} OX-S1: shortlist live\n- 2026-12-14 OX-S0: started/);
    expect((await fillWhereWeAre(o, row())).skipped).toMatch(/already rewrote/);
    // a new answer in the row replaces the answer now
    await fillWhereWeAre(o, { ...row({ runId: "run_3" }), answer: "Three of three green." });
    expect(fs.readFileSync(page, "utf8")).toContain("Three of three green.");
    expect((await fillWhereWeAre(o, row({ runId: "run_4", failed: true, outcome: "failed" }))).skipped).toMatch(/failed row/);
  });
});
