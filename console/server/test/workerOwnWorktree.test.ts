import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDb, type DB } from "../src/db.js";
import { McpT3Client, type T3Client } from "../src/t3/client.js";
import type { Dispatcher } from "../src/t3/dispatcher.js";
import { WORKTREE_CLIENT, sshWorktree, workerWorktreeName } from "../src/t3/hostDispatcher.js";
import { homeRepo, workerHost } from "../src/identity.js";
import { tempCheckout } from "./tempCheckout.js";
import { vi } from "vitest";

/**
 * workers committed in the console's shared checkout and its pull stopped (its health check red). A worker the
 * console's queue launches on the worker server now starts in its own worktree, made there before its thread; when
 * the worktree cannot be made, or T3 refuses to bind it, the worker still launches at the project root (never lost).
 */

const AT = tempCheckout("home_repo", ["AGENTS.md", "docs/spines/root.md", "docs/spines/m2-team-console.md"]).dir;

class FakeT3 implements T3Client {
  launches: any[] = [];
  refuseWorktree = false;
  private n = 0;
  async listProjects() {
    return [{ id: "mcp:agent-team", title: "home_repo", workspaceRoot: AT, repositoryIdentity: { displayName: "acme/home_repo" } }];
  }
  async listScheduledTasks() {
    return [];
  }
  async updateScheduledTask() {
    return undefined;
  }
  async deleteScheduledTask() {}
  async runScheduledTaskNow() {}
  async launchThread(input: any) {
    this.launches.push(input);
    if (input.worktreePath && this.refuseWorktree) throw new Error("t3_thread_launch: worktreePath is not a worktree of this project");
    return { threadId: `thread_${++this.n}` };
  }
  async sendToThread() {}
  async readThreadStatus() {
    return { status: "running", raw: {} };
  }
}

const dispatcher: Dispatcher = { pick: async () => ({ seat: "seat2", providerInstanceId: "claudeAgent_seat2" }), done: async () => {} } as never;

let cleanup: (() => void) | undefined;
afterEach(() => cleanup?.());

function setup(workerWorktree?: (repo: string, name: string) => Promise<string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "console-own-wt-"));
  const db: DB = openDb(path.join(dir, "console.db"));
  const t3 = new FakeT3();
  const remote = new FakeT3();
  const worker = { client: remote, ensure: async () => {}, publicUrl: "http://127.0.0.1:18799", setActivity() {}, touchTunnel() {}, maintain() {}, tunnelUp: () => true, ensuring: () => false, codingStatus: async () => ({ code: 0, stdout: "", stderr: "" }), probe: async () => ({ state: "reachable" as const }), close() {} };
  const app = createApp(db, {
    cycle: { enabled: true, t3, dispatcher, worker, hostDispatchers: { [workerHost()]: dispatcher }, workerWorktree, publicUrl: "http://127.0.0.1:18799", seatsFile: path.join(dir, "seats.json"), runState: async () => undefined },
  } as never);
  cleanup = () => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  const call = async (method: string, url: string, body?: unknown) => {
    const res = await app.request(url, { method, headers: body === undefined ? {} : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : undefined };
  };
  const queueOne = async () => {
    const m = (await call("POST", "/api/milestones", { title: "M2", repo: AT, path: "docs/spines/m2-team-console.md" })).json;
    const p = (await call("POST", "/api/personas", { name: "builder", remit: "build", model: "haiku" })).json;
    const a = (await call("POST", "/api/assignments", { milestoneId: m.id, personaId: p.id, cadence: { type: "interval", everyMinutes: 120 }, enabled: true })).json;
    const wake = (await call("POST", "/api/runs", { assignmentId: a.id, threadId: "home_1", seat: "seat1", summary: "wake" })).json;
    return call("POST", `/api/runs/${wake.id}/workers`, { ticket: "E907-S3", brief: "Fix the shared checkout.", clientRequestId: "w1" });
  };
  return { remote, queueOne, call };
}

describe("a queued worker starts in its own worktree ", () => {
  it("makes the worktree on the worker server, binds the thread to it and tells the worker so", async () => {
    const made: string[][] = [];
    const t = setup(async (repo, name) => (made.push([repo, name]), `/srv/wt/${repo}-${name}`));
    const r = await t.queueOne();
    expect(r.status).toBe(201);
    expect(made).toHaveLength(1);
    expect(made[0][0]).toBe(path.basename(AT));
    expect(made[0][1]).toMatch(/^E907-S3-w[0-9a-f]{8}$/);
    expect(t.remote.launches).toHaveLength(1);
    expect(t.remote.launches[0].worktreePath).toBe(`/srv/wt/${made[0][0]}-${made[0][1]}`);
    expect(t.remote.launches[0].message).toContain("Your thread starts in your own worktree /srv/wt/");
    expect((await t.call("GET", `/api/runs/${r.json.id}`)).json.outcome).toBe("running");
  });

  it("a worktree that cannot be made launches at the project root as before", async () => {
    const t = setup(async () => Promise.reject(new Error("no checkout of home_repo")));
    await t.queueOne();
    expect(t.remote.launches).toHaveLength(1);
    expect(t.remote.launches[0].worktreePath).toBeUndefined();
    expect(t.remote.launches[0].message).not.toContain("your own worktree");
  });

  it("T3 refusing to bind the worktree retries once at the root, never a lost worker", async () => {
    const t = setup(async (repo, name) => `/srv/wt/${repo}-${name}`);
    t.remote.refuseWorktree = true;
    const r = await t.queueOne();
    expect(t.remote.launches.map((l) => !!l.worktreePath)).toEqual([true, false]);
    expect((await t.call("GET", `/api/runs/${r.json.id}`)).json.outcome).toBe("running");
  });
});

describe("the worktree maker and the T3 launch", () => {
  it("runs the worker host's disk script worktree over ssh and returns its last line", async () => {
    const argvs: string[][] = [];
    const make = sshWorktree({ ssh: "sam@host1", knownHosts: "/k" }, { exec: async (argv) => (argvs.push(argv), "slim: 0.7 GB left out\n/srv/wt/team-E907-S3-wdc5e76f3\n") });
    expect(await make("team", "E907-S3-wdc5e76f3")).toBe("/srv/wt/team-E907-S3-wdc5e76f3");
    expect(argvs[0].at(-1)).toBe(`${WORKTREE_CLIENT()} team E907-S3-wdc5e76f3`);
    expect(WORKTREE_CLIENT()).toContain(`/${homeRepo()}/scripts/${workerHost()}_disk.py" worktree`);
    await expect(sshWorktree({ ssh: "w", knownHosts: "/k" }, { exec: async () => "exists: /x\n" })("team", "n")).rejects.toThrow(/no path/);
  });

  it("names the worktree by row and run, so the row stays readable and no digit follows the row code", () => {
    expect(workerWorktreeName("E907-S3", "run_dc5e76f3-f5a1-4087")).toBe("E907-S3-wdc5e76f3");
    expect(workerWorktreeName("E9 2h/x", "run_ab")).toBe("E9-2h-x-wab");
  });

  it("McpT3Client binds an existing worktree, else the root", async () => {
    const tokenFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "own-wt-tok-")), "token");
    fs.writeFileSync(tokenFile, "tok\n");
    const bodies: any[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        bodies.push(body);
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: body.method === "tools/call" ? { structuredContent: { threadId: "t1" } } : {} }), { headers: { "mcp-session-id": "s1" } });
      }),
    );
    try {
      const c = new McpT3Client("http://127.0.0.1:1/mcp", tokenFile, [0, 0]);
      await c.launchThread({ projectId: "p", title: "x", worktreePath: "/srv/wt/a-b" });
      await c.launchThread({ projectId: "p", title: "y" });
    } finally {
      vi.unstubAllGlobals();
    }
    const calls = bodies.filter((b) => b.method === "tools/call").map((b) => b.params.arguments.workspaceStrategy);
    expect(calls).toEqual([{ type: "existing_worktree", worktreePath: "/srv/wt/a-b" }, { type: "root" }]);
  });
});
