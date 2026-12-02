import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { T3Error, type T3Client } from "../src/t3/client.js";
import { openDb, type DB } from "../src/db.js";
import { createStore } from "../src/store.js";
import { createCycle } from "../src/cycle/service.js";
import { wakeStreak } from "../src/cycle/failedWakes.js";

// E907-S3: 440 wakes once failed at launch in 16 h ("Run now failed: host1 unavailable: start failed") and none of them
// reached the failed-wakes watch: those runs were closed without onRunEnded, so the watch never counted them, no inbox
// card or alarm went out for the worlds whose every wake failed.
const UNKNOWN_THREAD = '{"_tag":"OrchestratorMcpFailure","code":"not_found","message":"Thread mcp:ad45c28d-… not found."}';

class FakeT3 implements T3Client {
  sendError: Error | undefined;
  async listProjects() {
    return [{ id: "proj", title: "home_repo", workspaceRoot: "/srv/agent/github/home_repo" }];
  }
  async listScheduledTasks() { return []; }
  async updateScheduledTask() { return undefined; }
  async deleteScheduledTask() {}
  async runScheduledTaskNow() {}
  async launchThread() { return { threadId: "home" }; }
  async sendToThread() { if (this.sendError) throw this.sendError; }
  async readThreadStatus() { return { status: "idle", raw: {} }; }
}
const disp = { async pick() { return { seat: "seat1", providerInstanceId: "claudeAgent_seat1" }; }, async done() {} };

let cleanup: (() => void) | undefined;
beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => cleanup?.());

describe("a wake that fails at launch reaches the failed-wakes watch", () => {
  it("each launch failure calls onRunEnded with the failed run; three make a fresh streak", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "launchfail-"));
    const db: DB = openDb(path.join(dir, "c.db"));
    const t3 = new FakeT3();
    const store = createStore(db);
    const ended: string[] = [];
    const cycle = createCycle(db, store, { enabled: true, t3, dispatcher: disp, publicUrl: "http://x", onRunEnded: (id) => ended.push(id) });
    cleanup = () => { cycle.stop(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); };
    const m = store.createMilestone({ title: "M", repo: "/srv/agent/github/home_repo", path: "", owner: "", paused: false });
    const p = store.createPersona({ name: "mgr", remit: "r", skills: [], model: "sonnet", mayWrite: false, host: "main" });
    const a = store.createAssignment({ milestoneId: m.id, personaId: p.id, cadence: { type: "interval", everyMinutes: 120 }, enabled: true });
    const first = await cycle.runNow(a.id);
    store.updateRun(first.id, { outcome: "progressed", endedAt: new Date().toISOString() });

    t3.sendError = new T3Error(`t3_thread_send: ${UNKNOWN_THREAD}`);
    const failed: string[] = [];
    for (let i = 0; i < 3; i++) {
      const e = await cycle.runNow(a.id).catch((x) => x);
      expect(e.code).toBe("t3_error");
      failed.push(e.details.runId);
      expect(store.getRun(e.details.runId)!.outcome).toBe("failed");
      // runs are ordered by started_at (ms): keep them apart so the streak reads them in order
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(ended).toEqual(failed);
    const streak = wakeStreak(store.listRuns({ assignmentId: a.id, limit: 30 }));
    expect(streak).toMatchObject({ state: "failed", fresh: true });
  });
});
