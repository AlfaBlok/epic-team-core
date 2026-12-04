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

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "console-e10s67-"));
  const repo = path.join(dir, "repo");
  fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
  fs.writeFileSync(path.join(repo, "docs/epic.md"), "# EPIC\n## Current State\nNext action: S2\n");
  const db: DB = openDb(path.join(dir, "c.db"));
  const store = createStore(db);
  const treeFor = async (): Promise<Tree> => ({
    milestoneId: "m", root: node("PLAN-1", "docs/epic.md"),
    counts: { grey: 1, blue: 0, yellow: 0, red: 0, green: 0 }, nonGreen: 1, closed: 0, flagged: 0, source: "spines", warnings: [],
  });
  const cycle = createCycle(db, store, { enabled: true, t3: new FakeT3(), publicUrl: "http://x", treeFor, treeTodo: async () => "", repoDir: () => repo, dayGoal: () => "## Today's goal (Sam's daily standup, day 22, Fri 4 Dec): 4 of 4 open\n1. Set up Acme Clinic", wakeFirst: () => "Read first (EpicTeam: Get to EpicTeam MVP):" });
  cleanup = () => { cycle.stop(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); };
  const m = store.createMilestone({ title: "M", repo: "memo-social", path: "docs/epic.md", owner: "", paused: false });
  const p = store.createPersona({ name: "Listener", remit: "listen", skills: [], model: "claude-opus-5-5", mayWrite: true });
  const a = store.createAssignment({ milestoneId: m.id, personaId: p.id, cadence: { type: "interval", everyMinutes: 120 }, enabled: true });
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
  return { repo, cycle, a, cadence, finish, newest };
}

describe("E907-S67 every wake opens on today's goal", () => {
  it("the full prompt starts with it, before the persona's own first line", async () => {
    const t = setup();
    const w = await t.cadence();
    expect(w.prompt.startsWith("## Today's goal (Sam's daily standup, day 22")).toBe(true);
    expect(w.prompt.indexOf("Set up Acme Clinic")).toBeLessThan(w.prompt.indexOf("You are Listener"));
  });
});
