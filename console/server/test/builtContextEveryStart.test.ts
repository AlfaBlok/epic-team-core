import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb, type DB } from "../src/db.js";
import { createStore } from "../src/store.js";
import type { T3Client, T3MessagePage, T3ThreadMessage } from "../src/t3/client.js";
import { runnerDispatcher } from "../src/t3/dispatcher.js";
import { createChatSession, migrateDeskSessions } from "../src/desk/session.js";
import { BUILT_BY_CODE, builtByCode, stampSeed } from "../src/cycle/agentContext.js";
import { createVoice, VOICE_TOOLS } from "../src/voice/voice.js";
import { elevenCalls } from "../src/voice/elevenAgent.js";

/**
 * Blueprint step 3, iteration 3 (E907-S5): the starts iteration 2 (E907-S4) left on typed text (another world's desk and calls, a
 * repo desk, campaign and objective calls, the social briefer) open on context built by code too, each on its own
 * world's objectives, and every call keeps its stamp so step 3 counts calls as starts.
 */

let db: DB | undefined;
let dir: string | undefined;
afterEach(() => {
  db?.close();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  db = dir = undefined;
});

const SOCIAL = { question: '"Post twelve a day" (Sam, 2026-12-10, his newest word, on Testers)', objectives: [{ id: "social-testers", name: "Social: testers", answer: "4 of 10" }] };

class DeskT3 implements T3Client {
  calls: { op: string; args: any }[] = [];
  threads = new Map<string, T3ThreadMessage[]>();
  private n = 0;
  private pos = 0;
  ops = (op: string) => this.calls.filter((c) => c.op === op);
  async listProjects() {
    return [{ id: "p", title: "home_repo", workspaceRoot: "/srv/agent/github/home_repo" }];
  }
  async listScheduledTasks() {
    return [];
  }
  async updateScheduledTask() {
    return undefined;
  }
  async deleteScheduledTask() {}
  async runScheduledTaskNow() {}
  push(threadId: string, role: "user" | "assistant", text: string) {
    this.threads.get(threadId)!.push({ itemId: `i${++this.pos}`, position: this.pos, role, text, status: "completed", truncated: false, updatedAt: new Date().toISOString() });
  }
  async launchThread(input: { message?: string; modelSelection?: any }) {
    this.calls.push({ op: "launchThread", args: input });
    const threadId = `desk${++this.n}`;
    this.threads.set(threadId, []);
    if (input.message) this.push(threadId, "user", input.message);
    return { threadId };
  }
  async sendToThread(threadId: string, message: string) {
    this.calls.push({ op: "sendToThread", args: { threadId, message } });
    this.push(threadId, "user", message);
  }
  async readThreadStatus() {
    return { status: "idle", raw: {} };
  }
  async readThreadMessages(threadId: string): Promise<T3MessagePage> {
    const messages = this.threads.get(threadId) ?? [];
    return { messages, nextPosition: messages.at(-1)?.position ?? null, hasMore: false, archived: false };
  }
}


function chat(layers?: () => typeof SOCIAL | undefined) {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "e907s5-"));
  db = openDb(path.join(dir, "d.db"));
  migrateDeskSessions(db);
  db.prepare("INSERT INTO tenants (id, name, created_at) VALUES (?, ?, ?)").run("social", "social", new Date().toISOString());
  const t3 = new DeskT3();
  const d = runnerDispatcher(async (args) => (args[0] === "pick" ? JSON.stringify({ id: "seat1", via: "t3_delegate_task", providerInstanceId: "claudeAgent_seat1" }) : JSON.stringify({ ok: true })));
  const c = createChatSession(
    { db, store: createStore(db), t3, dispatcher: d, sendWaitMs: 50 },
    {
      key: "world-desk:social",
      repo: "home_repo",
      title: "Team desk · social",
      personaName: "Team desk",
      tenant: "social",
      remit: () => "r",
      seedMarker: "[world-desk seed]",
      updateMarker: "[world-desk update]",
      seedVersion: 1,
      seed: () => "[world-desk seed]\nYou are this world's desk.",
      update: () => "[world-desk update] v1",
      unavailable: "off",
      ...(layers ? { startRole: "desk", stampRow: "world-desk:social", layers } : {}),
    },
  );
  return { t3, c };
}

describe("another world's desk and a repo desk open on context built by code", () => {
  it("stampSeed keeps the marker first, the stamp right under it, its own text after the layers", () => {
    const s = stampSeed("[repo-desk seed]\nYou are the repo desk.", { role: "desk", row: "repo-desk:ms_1", layers: SOCIAL });
    expect(s.split("\n")[0]).toBe("[repo-desk seed]");
    expect(s.split("\n")[1].startsWith(BUILT_BY_CODE)).toBe(true);
    expect(builtByCode(s)).toEqual({ role: "desk", row: "repo-desk:ms_1", objective: "all" });
    expect(s.indexOf("Post twelve a day")).toBeLessThan(s.indexOf("You are the repo desk."));
    expect(s).toContain("1. Social: testers: 4 of 10");
    expect(stampSeed(s, { role: "desk", row: "x", layers: SOCIAL })).toBe(s); // built once, never twice
  });

  it("an update keeps its versioned marker first, so the chat still hides it", () => {
    const u = stampSeed("[world-desk update] v21\nThe list changed.", { role: "desk", row: "world-desk:social", layers: SOCIAL });
    expect(u.split("\n")[0]).toBe("[world-desk update] v21");
    expect(u.split("\n")[1].startsWith(BUILT_BY_CODE)).toBe(true);
  });

  it("a world desk with layers launches on its own world's objectives only, stamped", async () => {
    const { t3, c } = chat(() => SOCIAL);
    await c.view();
    const seed = t3.ops("launchThread")[0].args.message as string;
    expect(seed.split("\n")[0]).toBe("[world-desk seed]");
    expect(builtByCode(seed)).toEqual({ role: "desk", row: "world-desk:social", objective: "all" });
    expect(seed).toContain("Social: testers");
    expect(seed).not.toContain("Engine");
  });

  it("layers that cannot be read still start stamped, saying no objective is listed", async () => {
    const { t3, c } = chat(() => {
      throw new Error("no checkout");
    });
    await c.view();
    const seed = t3.ops("launchThread")[0].args.message as string;
    expect(builtByCode(seed)?.role).toBe("desk");
    expect(seed).toContain("No objective is listed yet.");
  });

  it("a chat with no layers is unchanged (a customer workspace's job chat)", async () => {
    const { t3, c } = chat();
    await c.view();
    expect(t3.ops("launchThread")[0].args.message).toBe("[world-desk seed]\nYou are this world's desk.");
  });
});

describe("every call keeps its stamp, so step 3 counts calls as starts", () => {
  const eleven = () => {
    const f = vi.fn(async (url: string) => {
      const u = new URL(url);
      const ok = (j: unknown) => new Response(JSON.stringify(j), { status: 200 });
      if (u.pathname === "/v1/convai/agents") return ok({ agents: [] });
      if (u.pathname === "/v1/convai/agents/create") return ok({ agent_id: "agent_en" });
      if (u.pathname === "/v1/convai/conversation/get-signed-url") return ok({ signed_url: "wss://el/conv?agent_id=agent_en" });
      return new Response("{}", { status: 404 });
    });
    return elevenCalls({ key: async () => "k", prompt: () => "p", firstMessage: () => "Hi", tools: () => VOICE_TOOLS as any, f: f as unknown as typeof fetch });
  };
  const none = async () => ({ text: "", waiting: 0, stuck: 0, working: 0 });

  it("a campaign call of another world: its stamp on the call row, read back by starts()", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "e907s5-voice-"));
    db = openDb(path.join(dir, "console.db"));
    const v = createVoice({ db, mint: vi.fn() as any, eleven: eleven(), layers: () => SOCIAL, quickStatus: none });
    const since = new Date(Date.now() - 60_000).toISOString();
    const s = await v.start();
    expect(builtByCode(s.instructions ?? "")).toEqual({ role: "voice", row: "call", objective: "all" });
    expect(s.instructions).toContain("Social: testers");
    const got = v.starts(since);
    expect(got).toHaveLength(1);
    expect(got[0].contextStamp?.startsWith(BUILT_BY_CODE)).toBe(true);
    expect(v.list()[0].contextStamp).toBe(got[0].contextStamp);
    await v.end(s.call.id, { reason: "hangup" });
  });

  it("a call with no layers keeps no stamp: counted as typed", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "e907s5-voice-"));
    db = openDb(path.join(dir, "console.db"));
    const v = createVoice({ db, mint: vi.fn() as any, eleven: eleven(), quickStatus: none });
    const since = new Date(Date.now() - 60_000).toISOString();
    const s = await v.start();
    expect(v.starts(since)[0].contextStamp).toBeUndefined();
    await v.end(s.call.id, { reason: "hangup" });
  });
});
