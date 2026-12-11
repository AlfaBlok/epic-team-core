import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDb, type DB } from "../src/db.js";
import type { T3Client } from "../src/t3/client.js";
import type { Dispatcher } from "../src/t3/dispatcher.js";
import { workerHost } from "../src/identity.js";
import type { SpineWriter } from "../src/inbox/spineWrite.js";
import {
  AUTONOMY_FILE,
  autonomyLine,
  autonomyRule,
  autonomyText,
  citesHisWords,
  configureAutonomy,
  DEFAULT_SETTING,
  heldRowsSection,
  holdOf,
  mountAutonomy,
  parseAutonomy,
  rowSource,
  workerHold,
} from "../src/autonomy.js";
import { workerBriefRules } from "../src/cycle/prompts.js";
import { tempCheckout } from "./tempCheckout.js";

// The owner's chat 10 Dec 23:30Z: "I want to start with me doing 80 of direction you do 20 suggestion action ...
// Can we have this setting in the ui? I think we went too fast into autonomy." One dial, 80/20 by default: the team starts
// only what he asked, and an idea of its own is held as a suggestion for his yes; a looser setting lets it run.

const SPINE = `# EPIC-907: The console

## Issue Ledger

| Row | Role | Owner | Task | Status | Depends | Base | Evidence | Verified | Next |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| E907-S1 | Ticket worker | unassigned | Make the inbox faster: his chat 10 Dec, "the inbox is slow" | ready | none | main | none | none | none |
| E907-S2 | Ticket worker | unassigned | Gap finder: a key result has no tracker, add one | ready | none | main | none | none | none |
| E907-S3 | Ticket worker | unassigned | Write the scorecard digest, the next step on the Plan tab | ready | none | main | none | none | none |
| E907-S4 | Ticket worker | unassigned | Rename the menu item | ready | none | main | none | none | none |

## Decisions

| Date | Outcome | Decision | Summary | Evidence | Revisit |
| --- | --- | --- | --- | --- | --- |
| 2026-12-10 | decided | E907-S4 ready on Sam's ask (L-37): "call it Inbox" | x | y | none |
`;

function repoWith(setting?: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "autonomy-"));
  fs.mkdirSync(path.join(dir, "docs", "spines"), { recursive: true });
  fs.writeFileSync(path.join(dir, "docs", "spines", "epic-907.md"), SPINE);
  if (setting) {
    fs.mkdirSync(path.join(dir, "docs", "blueprint"), { recursive: true });
    fs.writeFileSync(path.join(dir, AUTONOMY_FILE), JSON.stringify({ setting, since: "2026-12-11", by: "Sam" }));
  }
  return dir;
}

afterEach(() => configureAutonomy(undefined));

describe("the dial's setting", () => {
  it("defaults to 80/20 when the file is missing, broken or names an unknown step", () => {
    expect(DEFAULT_SETTING).toBe("80-20");
    expect(parseAutonomy(undefined).setting).toBe("80-20");
    expect(parseAutonomy("{not json").setting).toBe("80-20");
    expect(parseAutonomy(JSON.stringify({ setting: "100-0" })).setting).toBe("80-20");
    expect(parseAutonomy(JSON.stringify({ setting: "50-50", by: "Sam" }))).toMatchObject({ setting: "50-50", by: "Sam" });
  });

  it("turning it keeps the file's other fields", () => {
    const t = autonomyText(JSON.stringify({ about: "the dial", setting: "80-20" }), "50-50", "2026-12-12", "Sam");
    expect(JSON.parse(t)).toEqual({ about: "the dial", setting: "50-50", since: "2026-12-12", by: "Sam" });
  });

  it("the repo's own file is at 80/20 (the shipped default)", () => {
    const real = path.resolve(__dirname, "../../../..", AUTONOMY_FILE);
    expect(parseAutonomy(fs.readFileSync(real, "utf8")).setting).toBe("80-20");
  });
});

describe("his words cited", () => {
  it("reads his quotes, ids and 'his chat' as his words, and a team's own idea as none", () => {
    expect(citesHisWords('Make it faster: his chat 10 Dec, "slow"', "Sam")).toBe(true);
    expect(citesHisWords("from vn_9102e9d5", "Sam")).toBe(true);
    expect(citesHisWords("request ch_8aaf8f03", "Sam")).toBe(true);
    expect(citesHisWords('ready on Sam\'s ask (L-37): "call it Inbox"', "Sam")).toBe(true);
    expect(citesHisWords("active (relaunched by Sam 2026-12-10)", "Sam")).toBe(true);
    expect(citesHisWords("Gap finder: a key result has no tracker, add one", "Sam")).toBe(false);
    expect(citesHisWords("Rename the menu item", "Sam")).toBe(false);
  });

  it("finds a row's source in its spine: its own line, or a Decisions row naming it", () => {
    const dir = repoWith();
    expect(rowSource(dir, "E907-S1", "Sam")).toEqual({ cites: true, planStep: false });
    expect(rowSource(dir, "E907-S2", "Sam")).toEqual({ cites: false, planStep: false });
    expect(rowSource(dir, "E907-S3", "Sam")).toEqual({ cites: false, planStep: true });
    expect(rowSource(dir, "E907-S4", "Sam")).toEqual({ cites: true, planStep: false });
    expect(rowSource(dir, "E907-S9", "Sam")).toBeUndefined();
  });
});

describe("what each setting holds", () => {
  const own = { cites: false, planStep: false };
  const plan = { cites: false, planStep: true };
  const his = { cites: true, planStep: false };

  it("80/20 holds every row of the team's own as a suggestion, and starts what he asked", () => {
    expect(holdOf("80-20", his)).toBeUndefined();
    expect(holdOf("80-20", own)).toMatch(/suggestion for his yes, not started/);
    expect(holdOf("80-20", plan)).toMatch(/suggestion/);
  });

  it("50/50 also starts a planned step; 20/80 starts the team's own ideas", () => {
    expect(holdOf("50-50", plan)).toBeUndefined();
    expect(holdOf("50-50", own)).toMatch(/no step of a Plan he saw/);
    expect(holdOf("20-80", own)).toBeUndefined();
  });

  it("a wake lists the ready rows the dial holds, so a manager's own pick never starts them", () => {
    const dir = repoWith();
    const s = heldRowsSection(dir, ["E907-S1", "E907-S2", "E907-S3", "E907-S4"], { setting: "80-20" });
    expect(s.split("\n")[0]).toBe("## Held by the autonomy dial (80/20)");
    expect(s.split("\n").filter((l) => l.startsWith("- "))).toEqual(["- E907-S2", "- E907-S3"]);
    expect(heldRowsSection(dir, ["E907-S2", "E907-S3"], { setting: "50-50" }).split("\n").filter((l) => l.startsWith("- "))).toEqual(["- E907-S2"]);
    expect(heldRowsSection(dir, ["E907-S2"], { setting: "20-80" })).toBe("");
    expect(heldRowsSection(dir, ["E907-S1"], { setting: "80-20" })).toBe("");
  });

  it("every wake and every worker brief carry the setting in force", () => {
    expect(autonomyRule({ setting: "80-20", by: "Sam" })).toMatch(/^Autonomy dial: 80\/20, you direct, we suggest/);
    expect(autonomyRule({ setting: "80-20" })).toMatch(/file it as a `draft` row \(never ready, never started\) and offer it as one `idea` card/);
    expect(autonomyRule({ setting: "50-50" })).toMatch(/next step already written on a Plan he saw/);
    expect(autonomyRule({ setting: "20-80" })).toMatch(/your own ideas that move a red key result/);
    expect(workerBriefRules().some((r) => r.startsWith("Autonomy dial: 80/20"))).toBe(true);
    expect(autonomyLine({ setting: "80-20" })).toMatch(/^Autonomy dial 80\/20 \(you direct, we suggest\): start only what his words ask;/);
    expect(autonomyLine({ setting: "80-20" }).length).toBeLessThan(300);
  });
});

describe("the console's worker start reads the dial", () => {
  const AT = tempCheckout("home_repo", ["AGENTS.md", "docs/spines/root.md"]).dir;
  fs.writeFileSync(path.join(AT, "docs", "spines", "epic-907.md"), SPINE);
  fs.mkdirSync(path.join(AT, "docs", "blueprint"), { recursive: true });

  const t3: T3Client = {
    listProjects: async () => [{ id: "mcp:home", title: "home_repo", workspaceRoot: AT }],
    listScheduledTasks: async () => [],
    updateScheduledTask: async () => undefined,
    deleteScheduledTask: async () => {},
    runScheduledTaskNow: async () => {},
    launchThread: async () => ({ threadId: "thread_1" }),
    sendToThread: async () => {},
    readThreadStatus: async () => ({ status: "running", raw: {} }),
  } as never;
  const dispatcher: Dispatcher = { pick: async () => ({ seat: "seat2", providerInstanceId: "claudeAgent_seat2" }), done: async () => {} } as never;

  function setup(setting: string) {
    fs.writeFileSync(path.join(AT, AUTONOMY_FILE), JSON.stringify({ setting }));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "autonomy-app-"));
    const db: DB = openDb(path.join(dir, "console.db"));
    const worker = { client: t3, ensure: async () => {}, publicUrl: "http://127.0.0.1:18799", setActivity() {}, touchTunnel() {}, maintain() {}, tunnelUp: () => true, ensuring: () => false, codingStatus: async () => ({ code: 0, stdout: "", stderr: "" }), probe: async () => ({ state: "reachable" as const }), close() {} };
    const app = createApp(db, {
      cycle: { enabled: true, t3, dispatcher, worker, hostDispatchers: { [workerHost()]: dispatcher }, publicUrl: "http://127.0.0.1:18799", seatsFile: path.join(dir, "seats.json"), runState: async () => undefined },
    } as never);
    configureAutonomy(() => AT);
    const call = async (method: string, url: string, body?: unknown) => {
      const res = await app.request(url, { method, headers: body === undefined ? {} : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await res.text();
      return { status: res.status, json: text ? JSON.parse(text) : undefined };
    };
    const start = async (ticket: string, n: number) => {
      const m = (await call("POST", "/api/milestones", { title: "M2", repo: AT, path: "docs/spines/epic-907.md" })).json;
      const p = (await call("POST", "/api/personas", { name: `builder${n}`, remit: "build", model: "haiku" })).json;
      const a = (await call("POST", "/api/assignments", { milestoneId: m.id, personaId: p.id, cadence: { type: "interval", everyMinutes: 120 }, enabled: true })).json;
      const wake = (await call("POST", "/api/runs", { assignmentId: a.id, threadId: `home_${n}`, seat: "seat1", summary: "wake" })).json;
      return call("POST", `/api/runs/${wake.id}/workers`, { ticket, brief: "Do the row.", clientRequestId: `w-${ticket}-${n}` });
    };
    return { start, close: () => (db.close(), fs.rmSync(dir, { recursive: true, force: true })) };
  }

  it("at 80/20 a team-initiated row is held as a suggestion (409 autonomy_hold) and his row starts", async () => {
    const s = setup("80-20");
    try {
      const held = await s.start("E907-S2", 1);
      expect(held.status).toBe(409);
      expect(held.json.error.code).toBe("autonomy_hold");
      expect(held.json.error.message).toMatch(/^E907-S2: the autonomy dial is at 80\/20/);
      expect((await s.start("E907-S1", 2)).status).toBe(201);
    } finally {
      s.close();
    }
  });

  it("at a looser setting the same row runs", async () => {
    const s = setup("20-80");
    try {
      expect((await s.start("E907-S2", 3)).status).toBe(201);
    } finally {
      s.close();
    }
    expect(workerHold(AT, "E907-S3", { setting: "50-50" })).toBeUndefined();
    expect(workerHold(AT, "E907-S2", { setting: "50-50" })).toMatch(/suggestion/);
  });
});

describe("GET and PUT /api/autonomy", () => {
  function fakeWriter(): SpineWriter & { commits: string[] } {
    const commits: string[] = [];
    return {
      commits,
      async edit(o: { repoDir: string; path: string; edit: (t: string, d: string) => { skip: string } | { text: string; msg: string } }) {
        const file = path.join(o.repoDir, o.path);
        const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
        const e = o.edit(text, "2026-12-11");
        if ("skip" in e) return { status: "skipped", reason: e.skip };
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, e.text);
        commits.push(`${o.path}: ${e.msg}`);
        return { status: "written", sha: `sha${commits.length}` };
      },
    } as unknown as SpineWriter & { commits: string[] };
  }

  it("shows the three steps, and only the owner turns it, one commit to the repo", async () => {
    const dir = repoWith("80-20");
    const writer = fakeWriter();
    let owner = true;
    const api = new Hono();
    mountAutonomy(api, { writer, repo: () => dir, who: () => "Sam", refuse: () => (owner ? undefined : "a persona run") });
    const got = await (await api.request("/autonomy")).json();
    expect(got.setting).toBe("80-20");
    expect(got.settings.map((s: { id: string }) => s.id)).toEqual(["80-20", "50-50", "20-80"]);

    const put = (b: unknown) => api.request("/autonomy", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
    expect((await put({ setting: "100-0" })).status).toBe(400);
    owner = false;
    expect((await put({ setting: "50-50" })).status).toBe(403);
    owner = true;
    const r = await put({ setting: "50-50" });
    expect(r.status).toBe(200);
    expect((await r.json()).setting).toBe("50-50");
    expect(writer.commits).toEqual([`${AUTONOMY_FILE}: Sam: autonomy dial set to 50/50 (We also take the next planned step)`]);
    expect(JSON.parse(fs.readFileSync(path.join(dir, AUTONOMY_FILE), "utf8"))).toMatchObject({ setting: "50-50", since: "2026-12-11", by: "Sam" });
    expect((await put({ setting: "50-50" })).status).toBe(200);
    expect(writer.commits).toHaveLength(1);
  });
});
