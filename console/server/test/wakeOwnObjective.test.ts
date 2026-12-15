import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb, type DB } from "../src/db.js";
import type { T3Client } from "../src/t3/client.js";
import { createStore } from "../src/store.js";
import { createCycle } from "../src/cycle/service.js";
import type { Tree, TreeNode } from "../src/adapters/tree.js";

/** a change under the repo's data/ counts as news, so the cadence wake runs (no skip). */
class FakeT3 implements T3Client {
  async listProjects() {
    return [{ id: "proj", title: "home_repo", workspaceRoot: "/srv/agent/github/home_repo" }];
  }
  async listScheduledTasks() { return []; }
  async updateScheduledTask() { return undefined; }
  async deleteScheduledTask() {}
  async runScheduledTaskNow() {}
  async launchThread() { return { threadId: "t" }; }
  async sendToThread() {}
  async readThreadStatus() { return { status: "idle", raw: {} }; }
}

let cleanup: (() => void) | undefined;
afterEach(() => cleanup?.());

const node = (id: string, p: string): TreeNode => ({ key: id, id, kind: "spine", title: id, status: "active", color: "grey", path: p, children: [], flags: [] });

function setup(objective?: string) {
  const seen: Record<string, (string | undefined)[]> = { first: [], map: [], part: [] };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "console-own-objective-"));
  const repo = path.join(dir, "repo");
  fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
  fs.writeFileSync(path.join(repo, "docs/epic.md"), "# EPIC\n## Current State\nNext action: S2\n");
  const db: DB = openDb(path.join(dir, "c.db"));
  const store = createStore(db);
  const treeFor = async (): Promise<Tree> => ({
    milestoneId: "m", root: node("PLAN-1", "docs/epic.md"),
    counts: { grey: 1, blue: 0, yellow: 0, red: 0, green: 0 }, nonGreen: 1, closed: 0, flagged: 0, source: "spines", warnings: [],
  });
  const cycle = createCycle(db, store, { enabled: true, t3: new FakeT3(), publicUrl: "http://x", treeFor, treeTodo: async () => "", repoDir: () => repo, wakeFirst: (_m, o) => { seen.first.push(o); return `Read first (${o ?? "the milestone's objective"}):`; },
    totemMap: async (_m, o) => { seen.map.push(o); return `Where we are (${o ?? "milestone"})`; },
    yourPart: async (_m, _p, o) => { seen.part.push(o); return `Your part (${o ?? "milestone"})`; },
  });
  cleanup = () => { cycle.stop(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); };
  const m = store.createMilestone({ title: "M", repo: "memo-social", path: "docs/epic.md", owner: "", paused: false });
  const p = store.createPersona({ name: "Listener", remit: "listen", skills: [], model: "claude-opus-5-5", mayWrite: true });
  const a = store.createAssignment({ milestoneId: m.id, personaId: p.id, cadence: { type: "interval", everyMinutes: 120 }, enabled: true, ...(objective ? { objective } : {}) });
  const newest = () => store.listRuns({ assignmentId: a.id }).find((r) => !r.parentRunId)!;
  const cadence = async () => {
    const w = await cycle.wake(a.id, { threadId: "home" });
    return { ...w, real: w.run?.outcome === "running" };
  };
  const finish = async (edit?: () => void) => {
    const r = newest();
    edit?.();
    store.updateRun(r.id, { outcome: "idle", endedAt: new Date(Date.now() + 1).toISOString() });
    cycle.runEnded(r.id);
    await cycle.settled();
    return r;
  };
  return { repo, cycle, a, cadence, finish, newest, seen };
}

describe("each wake opens on its own objective", () => {
  it("an assignment naming an objective hands it to Read first, where we are and your part", async () => {
    const t = setup("one-engine");
    const w = await t.cadence();
    expect(t.seen.map).toEqual(["one-engine"]);
    expect(t.seen.part).toEqual(["one-engine"]);
    expect(w.prompt).toContain("Where we are (one-engine)");
    expect(w.prompt).not.toContain("Where we are (milestone)");
  });
  it("an assignment naming none falls back to the milestone", async () => {
    const t = setup();
    const w = await t.cadence();
    expect(t.seen.map).toEqual([undefined]);
    expect(w.prompt).toContain("Where we are (milestone)");
  });
});
