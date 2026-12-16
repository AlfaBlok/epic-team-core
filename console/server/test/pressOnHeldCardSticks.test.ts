import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDb, type DB } from "../src/db.js";
import { createStore } from "../src/store.js";
import type { PressWorker } from "../src/press/mount.js";
import type { T3Client } from "../src/t3/client.js";
import type { Dispatcher } from "../src/t3/dispatcher.js";
import { git, makeRepo, spineText } from "./reviewFixture.js";

/**
 * E948-S326, his voice note 15 Dec 22:58Z: "I believe I have answered these cards several times. They keep showing up in
 * the inbox." Two of his presses were lost that day (E948-S325 found them in the press log):
 *  1. E905-S405 "Yes: keep it" 20:30Z: a card-check worker had claimed the row 3 minutes before (review -> active), so the
 *     press was kept only as a Decisions note and the card came back. Now the press closes the row it was meant for.
 *  2. E948-S323 Yes 20:28Z, 22:47Z, 22:57Z: refused "not live yet: answered 401", the link check fetching a link on our own
 *     console host without his sign-in. Now a sign-in answer from our own host counts as live and the press lands.
 */
const SPINE = "docs/spines/inbox.md";
const OWN = "team.example.com";
const card = (ref: string, evidence: string, options: string[]) =>
  [
    "---",
    `row: ${ref}`,
    "title: The objective manager was made to follow your switch.",
    "goal: Every objective you switch on has its manager.",
    "delivered:",
    '  - "✓ Switching an objective on switches its manager on."',
    `evidence: "[Open the page](${evidence})"`,
    "look: The switch row, then the manager it turned on.",
    "screenshot: shot.png",
    `source: 'Your card answer, 15 Dec: "one objective"'`,
    "decision: Keep the manager following your switch? We recommend yes.",
    "options:",
    ...options.map((o) => `  - "${o}"`),
    "confirm: yes",
    "---",
    "",
  ].join("\n");
const DECISIONS = ["", "## Decisions", "", "| Date | Outcome | Decision | Summary | Evidence | Revisit |", "|---|---|---|---|---|---|", "| 2026-12-14 | accepted | opened | the inbox | none | none |", ""];

class FakeT3 {
  sent: string[] = [];
  async listProjects() {
    return [{ id: "proj", title: "acme", workspaceRoot: "/nowhere/acme" }];
  }
  async listScheduledTasks() {
    return [];
  }
  async updateScheduledTask() {}
  async deleteScheduledTask() {}
  async runScheduledTaskNow() {}
  async launchThread(i: { prompt?: string }) {
    this.sent.push(String(i?.prompt ?? ""));
    return { threadId: "thread_1" };
  }
  async sendToThread(_t: string, text: string) {
    this.sent.push(String(text ?? ""));
  }
  async readThreadStatus() {
    return { status: "idle", raw: {} };
  }
}

let cleanup: (() => void)[] = [];
afterEach(() => {
  for (const f of cleanup.reverse()) f();
  cleanup = [];
});

function world(rows: { id: string; evidence: string; options: string[] }[]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "console-e48s326-"));
  const writeRoot = fs.mkdtempSync(path.join(os.tmpdir(), "console-e48s326-write-"));
  const db: DB = openDb(path.join(root, "console.db"));
  const files: Record<string, string> = {
    [SPINE]: spineText("EPIC-948", "Review inbox", rows.map((r) => ({ id: r.id, title: `card ${r.id}`, status: "review", evidence: `[page](${r.evidence})`, verified: "2026-12-15T19:28Z" }))) + DECISIONS.join("\n"),
    "docs/cards/shot.png": "",
  };
  for (const r of rows) files[`docs/cards/${r.id}.md`] = card(r.id, r.evidence, r.options);
  const repo = makeRepo(root, "acme", files, { cards: false });
  // our own console host answers 401 without a sign-in (cloud.epicteam.app/api/homes/file, 15 Dec); other pages answer 200
  const live = (async (u: string) => new Response("<h1>ok</h1>", { status: String(u).startsWith("http://127.0.0.1:1/") ? 401 : 200 })) as unknown as typeof fetch;
  const t3 = new FakeT3();
  let worker: PressWorker | undefined;
  const app = createApp(db, {
    read: { reposRoot: root, seatsFile: path.join(root, "seats.json"), listThreads: async () => [] },
    review: { live: { fetch: live, consoleHosts: [OWN], localOrigin: "http://127.0.0.1:1" } },
    presses: { retryMs: [0], heldRetryMs: 0, onWorker: (w) => (worker = w), answerFirst: true },
    writeClones: { root: writeRoot },
    cycle: { enabled: true, t3: t3 as unknown as T3Client, dispatcher: { pick: async () => ({ seat: "seat1", providerInstanceId: "x" }), done: async () => {} } as unknown as Dispatcher, publicUrl: "http://console.test" },
  });
  const s = createStore(db);
  const m = s.createMilestone({ title: "acme", repo: "acme", path: SPINE, owner: "Sam", paused: false });
  const p = s.createPersona({ name: "Delivery Manager", remit: "run", skills: [], model: "opus", mayWrite: true });
  const a = s.createAssignment({ milestoneId: m.id, personaId: p.id, cadence: { type: "interval", everyMinutes: 60 }, enabled: true });
  const req = async (method: string, url: string, body?: unknown) => {
    const res = await app.request(
      url,
      { method, headers: body !== undefined ? { "content-type": "application/json" } : {}, body: body === undefined ? undefined : JSON.stringify(body) },
      { incoming: { socket: { remoteAddress: "127.0.0.1" } } },
    );
    const text = await res.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: res.status, json, pressId: res.headers.get("x-press-id") };
  };
  const until = async (id: string) => {
    for (let i = 0; i < 400; i++) {
      const pr = (await req("GET", `/api/presses/${id}`)).json;
      if (pr.state !== "landing") return pr;
      if (i % 4 === 3) await worker!.tick();
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`press ${id} still landing`);
  };
  const cards = async () => {
    await req("GET", "/api/review-items?wait=1");
    await new Promise((r) => setTimeout(r, 30));
    return (await req("GET", "/api/review-items?wait=1")).json as { id: string; ref: string; state?: string }[];
  };
  const wakes = () => (db.prepare("SELECT * FROM runs WHERE assignment_id = ?").all(a.id) as Record<string, unknown>[]).map((r) => JSON.stringify(r));
  /** a worker's claim on origin, as claim.py writes it: owner cell claimed, status `active`. */
  const claim = (id: string) => {
    const lines = repo.read(SPINE).split("\n");
    const i = lines.findIndex((l) => l.startsWith(`| ${id} |`));
    const cells = lines[i].split(" | ");
    cells[4] = "active";
    lines[i] = cells.join(" | ");
    fs.writeFileSync(path.join(repo.dir, SPINE), lines.join("\n"));
    git(repo.dir, "commit", "-q", "-am", `Claim ${id}: run_check`);
    git(repo.dir, "push", "-q", "origin", "main");
  };
  const origin = () => git(repo.bare, "show", `main:${SPINE}`);
  const rowLine = (id: string) => origin().split("\n").find((l) => l.startsWith(`| ${id} |`)) ?? "";
  cleanup.push(() => {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(writeRoot, { recursive: true, force: true });
  });
  return { req, until, cards, claim, origin, rowLine, wakes };
}

describe("E948-S326: his presses stick when a worker holds the card or its link needs sign-in", () => {
  it("replay E905-S405: his Yes on a card a worker claimed a moment before closes its row, never a note only", async () => {
    const w = world([{ id: "E905-S405", evidence: "http://pages.example:19584/#switch", options: ["Yes: keep it", "No: say what to change in a note"] }]);
    const [c] = await w.cards();
    expect(c.ref).toBe("E905-S405");
    // 20:27Z: a card-check worker claims the row (review -> active); his inbox still shows the card
    w.claim("E905-S405");
    // 20:30Z: he presses "Yes: keep it"
    const r = await w.req("POST", `/api/review-items/${encodeURIComponent(c.id)}/complete`, { start: [], park: [], choice: "Yes: keep it" });
    expect(r.status).toBe(202);
    const p = await w.until(r.pressId!);
    expect(p, JSON.stringify(p)).toMatchObject({ state: "landed" });
    expect(p.response.state).toBe("approved");
    expect(p.response.movedOn.line).toMatch(/Your answer closed it/);
    // the row is closed as his own close would, and his press is also on the Decisions table
    expect(w.rowLine("E905-S405")).toMatch(/\| done \(approved by Sam \d{4}-\d{2}-\d{2}, chose Yes: keep it\) \|/);
    expect(w.origin()).toMatch(/E905-S405: Sam's press "Yes: keep it" on E905-S405's card landed on E905-S405's own row/);
    // the card does not come back
    expect((await w.cards()).some((x) => x.ref === "E905-S405")).toBe(false);
  });

  it("a press that starts new work on a held card stays a note for its worker (nothing closed under it)", async () => {
    const w = world([{ id: "E905-S406", evidence: "http://pages.example:19584/#switch", options: ["Yes: keep it", "No: we redo the switch page"] }]);
    const [c] = await w.cards();
    w.claim("E905-S406");
    const r = await w.req("POST", `/api/review-items/${encodeURIComponent(c.id)}/complete`, { start: [], park: [], choice: "No: we redo the switch page" });
    const p = await w.until(r.pressId!);
    expect(p, JSON.stringify(p)).toMatchObject({ state: "landed" });
    expect(w.rowLine("E905-S406")).toMatch(/\| active \|/);
    expect(w.origin()).toMatch(/E905-S406: Sam's press "No: we redo the switch page" on E905-S406's card landed/);
  });

  it("replay E948-S323: his Yes on a card whose link on our own host wants a sign-in (401) lands, never 'not live yet'", async () => {
    const w = world([{ id: "E948-S323", evidence: `https://${OWN}/api/homes/file?path=docs%2Fcards%2FE948-S323.md`, options: ["Yes: it works now", "No: I am still logged out"] }]);
    const [c] = await w.cards();
    expect(c.ref).toBe("E948-S323");
    const r = await w.req("POST", `/api/review-items/${encodeURIComponent(c.id)}/complete`, { start: [], park: [], choice: "Yes: it works now" });
    const p = await w.until(r.pressId!);
    expect(p, JSON.stringify(p)).toMatchObject({ state: "landed" });
    expect(JSON.stringify(p)).not.toContain("not live yet");
    expect(w.rowLine("E948-S323")).toMatch(/\| done \(approved by Sam \d{4}-\d{2}-\d{2}, chose Yes: it works now\) \|/);
  });
});
