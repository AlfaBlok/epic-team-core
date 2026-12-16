import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDb, type DB } from "../src/db.js";
import { createStore } from "../src/store.js";
import { createCycle } from "../src/cycle/service.js";
import type { T3Client } from "../src/t3/client.js";
import { runnerDispatcher } from "../src/t3/dispatcher.js";

/**
 * a Delivery Manager wake on its own objective stops carrying the
 * milestone-wide chores (other objectives below green, roll-ups, the desk inbox of other worlds, launch board reds);
 * the milestone's general Delivery Manager keeps them, and with no general one the objective wake keeps them.
 */

class FakeT3 implements T3Client {
  messages: string[] = [];
  launched = 0;
  async listProjects() {
    return [{ id: "proj", title: "home_repo", workspaceRoot: "/srv/agent/github/home_repo" }];
  }
  async listScheduledTasks() { return []; }
  async updateScheduledTask() { return undefined; }
  async deleteScheduledTask() {}
  async runScheduledTaskNow() {}
  async launchThread(input: { projectId: string; title: string; message?: string }) {
    this.messages.push(input.message ?? "");
    return { threadId: `home${++this.launched}` };
  }
  async sendToThread(_threadId: string, text: string) {
    this.messages.push(text);
  }
  async readThreadStatus() { return { status: "idle", raw: {} }; }
}

let cleanup: (() => void) | undefined;
afterEach(() => cleanup?.());

const WIDE = ["## Desk inbox (720 open notes from other worlds)", "## Objectives of this milestone below green", "## Launch board reds"];

function setup(general: boolean) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wake-scope-"));
  const db: DB = openDb(path.join(dir, "c.db"));
  const store = createStore(db);
  const t3 = new FakeT3();
  const d = runnerDispatcher(async (args) => (args[0] === "pick" ? JSON.stringify({ id: "seat1", via: "t3_delegate_task", providerInstanceId: "claudeAgent_seat1" }) : JSON.stringify({ ok: true })));
  const cycle = createCycle(db, store, {
    enabled: true, t3, dispatcher: d, publicUrl: "http://x", sendRetryMs: 0,
    deskInbox: async () => WIDE[0],
    // a wake on its own objective gets the life cycle of its own objective only
    objectives: async (_m: unknown, objective?: string) =>
      objective ? { section: `${WIDE[1]}\n- [objective ${objective}] stalled`, idle: [objective] } : { section: `${WIDE[1]}\n- [objective epicteam-mvp] stalled\n- [objective kernel] stalled`, idle: ["epicteam-mvp", "kernel"] },
    launchDrafts: async () => WIDE[2],
  });
  cleanup = () => { cycle.stop(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); };
  const m = store.createMilestone({ title: "M", repo: "/srv/agent/github/home_repo", path: "", owner: "", paused: false });
  const p = store.createPersona({ name: "Delivery Manager", remit: "r", skills: [], model: "sonnet", mayWrite: false, host: "host1" });
  const a = store.createAssignment({ milestoneId: m.id, personaId: p.id, cadence: { type: "interval", everyMinutes: 120 }, enabled: true, objective: "kernel" });
  const g = general ? store.createAssignment({ milestoneId: m.id, personaId: p.id, cadence: { type: "interval", everyMinutes: 120 }, enabled: true }) : undefined;
  return { t3, store, cycle, a, g };
}

describe("a wake on its own objective leaves other objectives' chores to the general Delivery Manager", () => {
  it("the objective wake drops them and says where they went; the general wake keeps them", async () => {
    const t = setup(true);
    const mine = (await t.cycle.wake(t.a.id, { threadId: "home" })).prompt;
    for (const s of [WIDE[0], WIDE[2]]) expect(mine).not.toContain(s);
    expect(mine).toContain("[objective kernel] stalled"); // its own life cycle
    expect(mine).not.toContain("[objective epicteam-mvp]");
    expect(mine).toContain("This wake is on `kernel` only");
    const general = (await t.cycle.wake(t.g!.id, { threadId: "home2" })).prompt;
    for (const s of WIDE) expect(general).toContain(s);
    expect(general).not.toContain("## Not in this wake");
  });

  it("with no general Delivery Manager on the milestone the objective wake keeps them, so no note is lost", async () => {
    const t = setup(false);
    const mine = (await t.cycle.wake(t.a.id, { threadId: "home" })).prompt;
    for (const s of WIDE) expect(mine).toContain(s);
    expect(mine).not.toContain("## Not in this wake");
  });

  it("only its own objective below green is news for its cadence check", async () => {
    const t = setup(true);
    const c = (await t.cycle.wakeCheck(t.a.id)) as { idleObjectives?: string[] } | undefined;
    expect(c?.idleObjectives).toEqual(["kernel"]);
    const g = (await t.cycle.wakeCheck(t.g!.id)) as { idleObjectives?: string[] } | undefined;
    expect(g?.idleObjectives).toEqual(["epicteam-mvp", "kernel"]);
  });
});
