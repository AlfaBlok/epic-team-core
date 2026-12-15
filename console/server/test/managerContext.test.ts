import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDb, type DB } from "../src/db.js";
import { createStore } from "../src/store.js";
import { createCycle } from "../src/cycle/service.js";
import type { T3Client } from "../src/t3/client.js";
import { runnerDispatcher } from "../src/t3/dispatcher.js";
import { vi } from "vitest";
import { SEED_MARKER, deskSeed, updateMessage } from "../src/desk/desk.js";
import { createVoice, PACE_FIRST, OPENING_LINE } from "../src/voice/voice.js";
import { elevenCalls } from "../src/voice/elevenAgent.js";
import { VOICE_TOOLS } from "../src/voice/voice.js";
import { BUILT_BY_CODE, COMPANY_HEAD, DEPARTMENT_HEAD, QUESTION_HEAD, buildWakeContext, builtByCode, refuseUnbuilt, scopeContext } from "../src/cycle/agentContext.js";

/**
 * Blueprint step 3, iteration 2 (E907-S4): managers, the desk and the call voice start on context built by code too.
 * Iteration 1 (E907-S3) built it for workers only: 220 of 328 agent starts a day were persona wakes that still began
 * on a typed stub, the objective's index and his newest word only somewhere inside it.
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

const INDEX = "## What we already know: One engine (its chapter index)\n### Key results\n- red: The blueprint refactor is complete";

function setup(objective = "one-engine") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wake-context-"));
  const db: DB = openDb(path.join(dir, "c.db"));
  const store = createStore(db);
  const t3 = new FakeT3();
  const d = runnerDispatcher(async (args) => (args[0] === "pick" ? JSON.stringify({ id: "seat1", via: "t3_delegate_task", providerInstanceId: "claudeAgent_seat1" }) : JSON.stringify({ ok: true })));
  const cycle = createCycle(db, store, {
    enabled: true, t3, dispatcher: d, publicUrl: "http://x", sendRetryMs: 0,
    wakeFirst: () => "Read first (One engine):\n- Where we are now: step 3 partly",
    wakeLayers: (_m, o) => ({ objective: o, question: `"Can we implement new blueprint then?" (9 Dec)`, index: INDEX }),
  });
  cleanup = () => { cycle.stop(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); };
  const m = store.createMilestone({ title: "M", repo: "/srv/agent/github/home_repo", path: "", owner: "", paused: false });
  const p = store.createPersona({ name: "Delivery Manager", remit: "r", skills: [], model: "sonnet", mayWrite: false, host: "host1" });
  const a = store.createAssignment({ milestoneId: m.id, personaId: p.id, cadence: { type: "interval", everyMinutes: 120 }, enabled: true, objective });
  return { t3, store, cycle, a };
}

describe("a persona wake starts on context built by code (E907-S4)", () => {
  it("builds the same four layers as a worker, the wake itself as the ticket", () => {
    const msg = buildWakeContext({ assignmentId: "as_1", objective: "one-engine", question: `"Can we implement new blueprint then?"`, index: INDEX, wake: ["Agent-team console wake for assignment as_1."] });
    expect(msg.startsWith(`${BUILT_BY_CODE}: role manager, row as_1, objective one-engine`)).toBe(true);
    const at = (s: string) => msg.indexOf(s);
    expect(at(`## ${QUESTION_HEAD}`)).toBeLessThan(at(`## ${COMPANY_HEAD}`));
    expect(at(`## ${COMPANY_HEAD}`)).toBeLessThan(at(`## ${DEPARTMENT_HEAD}: one-engine`));
    expect(at(INDEX)).toBeLessThan(at("Agent-team console wake for assignment as_1."));
    expect(msg).toContain("Can we implement new blueprint then?");
    expect(builtByCode(msg)).toEqual({ role: "manager", row: "as_1", objective: "one-engine" });
    expect(() => refuseUnbuilt(msg, "manager")).not.toThrow();
    expect(() => refuseUnbuilt("Agent-team console wake for assignment as_1.", "manager")).toThrow(/refused/);
  });

  it("Run now's first message and every later wake open with the stamp, and the run keeps it", async () => {
    const t = setup();
    const first = await t.cycle.runNow(t.a.id);
    t.store.updateRun(first.id, { outcome: "progressed", endedAt: new Date().toISOString() });
    const second = await t.cycle.runNow(t.a.id);
    expect(t.t3.messages).toHaveLength(2);
    for (const msg of t.t3.messages) {
      expect(builtByCode(msg)).toMatchObject({ role: "manager", row: t.a.id, objective: "one-engine" });
      expect(msg.indexOf("Can we implement new blueprint then?")).toBeLessThan(msg.indexOf("Agent-team console wake for assignment"));
      expect(msg).toContain(INDEX);
      expect(msg).toContain("Where we are now: step 3 partly");
    }
    for (const r of [first, second]) expect(t.store.getRun(r.id)?.contextStamp).toMatch(new RegExp(`^${BUILT_BY_CODE}: role manager, row ${t.a.id}`));
  });

  it("a wake on no known objective still starts stamped, saying so", async () => {
    const t = setup("");
    await t.cycle.runNow(t.a.id);
    expect(builtByCode(t.t3.messages[0])).toMatchObject({ role: "manager", objective: "none" });
  });
});

describe("the desk and the call voice open on the same layers (E907-S4)", () => {
  it("one scope context: his question, the company rules, his objectives in his order", () => {
    const ctx = scopeContext({ role: "desk", row: "team-desk", question: `"Can we implement new blueprint then?"`, objectives: [
      { id: "kernel-keep-clear-priorities", name: "Kernel: Keep clear priorities", answer: "3 of 7 steps live" },
      { id: "social-launch", name: "Social launch" },
    ], tail: ["You are the Team desk."] });
    expect(builtByCode(ctx)).toEqual({ role: "desk", row: "team-desk", objective: "all" });
    expect(ctx.indexOf("Can we implement")).toBeLessThan(ctx.indexOf(`## ${COMPANY_HEAD}`));
    expect(ctx.indexOf("1. Kernel: Keep clear priorities")).toBeLessThan(ctx.indexOf("2. Social launch"));
    expect(ctx).toContain("objective_index.py chapter kernel-keep-clear-priorities");
    expect(ctx.indexOf("You are the Team desk.")).toBeGreaterThan(ctx.indexOf("2. Social launch"));
  });

  const layers = { question: `"Can we implement new blueprint then?" (Sam, 2026-12-09)`, objectives: [{ id: "one-engine", name: "One engine", answer: "3 of 7 steps live" }] };

  it("the desk's seed keeps its marker first, then the stamp and the layers, then its own text", () => {
    const seed = deskSeed({ persona: { name: "Team desk", remit: "dispatch" }, publicUrl: "http://x", reposRoot: "/r", layers });
    expect(seed.startsWith(`${SEED_MARKER}\n${BUILT_BY_CODE}: role desk, row team-desk, objective all`)).toBe(true);
    expect(() => refuseUnbuilt(seed, "desk")).not.toThrow();
    expect(seed.indexOf("Can we implement")).toBeLessThan(seed.indexOf("You are Team desk"));
    expect(seed.indexOf("1. One engine: 3 of 7 steps live")).toBeLessThan(seed.indexOf("## Your remit"));
    // the live desk reads them now, through its one versioned update
    expect(updateMessage("http://x", undefined, layers)).toContain("1. One engine: 3 of 7 steps live");
  });

  it("a call opens stamped, the first rules still first under the stamp, then his word and his objectives", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wake-context-voice-"));
    const db = openDb(path.join(dir, "console.db"));
    const f = vi.fn(async (url: string) => {
      const u = new URL(url);
      const ok = (j: unknown) => new Response(JSON.stringify(j), { status: 200 });
      if (u.pathname === "/v1/convai/agents") return ok({ agents: [] });
      if (u.pathname === "/v1/convai/agents/create") return ok({ agent_id: "agent_en" });
      if (u.pathname === "/v1/convai/conversation/get-signed-url") return ok({ signed_url: "wss://el/conv?agent_id=agent_en" });
      return new Response("{}", { status: 404 });
    });
    const eleven = elevenCalls({ key: async () => "k", prompt: () => "p", firstMessage: () => "Hi", tools: () => VOICE_TOOLS as any, f: f as unknown as typeof fetch });
    const v = createVoice({ db, mint: vi.fn() as any, eleven, layers: () => layers, quickStatus: async () => ({ text: "", waiting: 0, stuck: 0, working: 0 }) });
    const s = await v.start();
    const text = s.instructions ?? "";
    expect(builtByCode(text)).toEqual({ role: "voice", row: "call", objective: "all" });
    expect(text.split("\n").slice(1, 4).join("\n")).toContain(PACE_FIRST.split("\n")[0]);
    expect(text.indexOf("Can we implement")).toBeLessThan(text.indexOf("1. One engine"));
    expect(text.indexOf("1. One engine")).toBeLessThan(text.indexOf(OPENING_LINE));
    expect(s.greeting).toBe(OPENING_LINE);
    await v.end(s.call.id, { reason: "hangup" });
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
