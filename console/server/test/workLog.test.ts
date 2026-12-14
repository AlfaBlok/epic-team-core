import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import type { Ticket } from "../src/tickets/ticketIndex.js";
import { createTicketQueue, type QueueTicket } from "../src/tickets/ticketQueue.js";
import { createTicketWatch } from "../src/tickets/ticketWatch.js";
import { createWorkLog, filledFromLog, linksIn, ticketOfRun, workerRunsEndedSince } from "../src/tickets/workLog.js";

/**
 * The blueprint's build step 4 (docs/blueprint/README.md, "nothing gets lost, the work log"): one record of a finish
 *. The first tests are the probes of replay cases F14 ("A result stayed inside another run") and F71 ("Step
 * runs ended with no work log row and no failed row", 13 Dec) in docs/blueprint/replay/cases.json: written red first.
 */
const T0 = Date.parse("2026-12-12T08:00:00Z");
const tk = (p: Partial<Ticket> = {}): Ticket => ({
  repo: "one-offs",
  id: "OX-S1",
  world: null,
  epic: null,
  spine: "docs/spines/root.md",
  title: "Three light laptops (request vn_28d7b08a)",
  state: "active",
  status: "active",
  owner: "Ticket worker",
  dispatched: 0,
  lease_until: null,
  kr: [],
  his_words: ["Find me three light laptops (vn_28d7b08a)"],
  made: "2026-12-12T08:00Z",
  last_moved: "2026-12-12T08:00Z",
  link: null,
  next: null,
  why: null,
  ...p,
});
const K = "one-offs/OX-S1";

function rig() {
  const db = openDb(":memory:");
  let now = T0;
  const clock = () => new Date(now);
  const queue = createTicketQueue(db, { now: clock });
  const log = createWorkLog(db, { now: clock });
  const s = {
    tickets: [tk()] as Ticket[],
    run: undefined as { id: string; alive: boolean; started?: string; ended?: string } | undefined,
    ended: [] as { id: string; code: string; ended: string }[],
    queued: [] as string[],
    woke: [] as { id: string; text: string; key: string }[],
    reopened: [] as { id: string; why: string }[],
  };
  const watch = createTicketWatch({
    queue,
    tickets: () => s.tickets,
    cards: async () => new Map(),
    runOf: () => s.run,
    queueRow: async (t: QueueTicket) => void s.queued.push(t.id),
    refresh: async () => undefined,
    wake: async (t: QueueTicket, text: string, key: string) => void s.woke.push({ id: t.id, text, key }),
    reopen: async (t: QueueTicket, why: string) => {
      s.reopened.push({ id: t.id, why });
      return true;
    },
    workLog: log,
    endedWorkers: (since: string) => s.ended.filter((e) => e.ended >= since && !log.entryOf(e.id)),
    now: clock,
  });
  const tick = watch.tick;
  watch.tick = async () => {
    const rep = await tick();
    await watch.settled();
    return rep;
  };
  return { db, queue, log, watch, s, at: (min: number) => (now = T0 + min * 60_000), iso: (min: number) => new Date(T0 + min * 60_000).toISOString() };
}

describe("the work log, one record of a finish (blueprint step 4)", () => {
  it("F14: a run that ends without its work log row cannot pass as done: a failed row and a note on its ticket, and its deadline retries it", async () => {
    const r = rig();
    r.s.run = { id: "run_a1", alive: true, started: r.iso(0) };
    await r.watch.tick();
    // the run ends with no finishing report: its result stayed inside it
    r.at(30);
    r.s.run = { id: "run_a1", alive: false, started: r.iso(0), ended: r.iso(29) };
    r.s.ended = [{ id: "run_a1", code: "OX-S1", ended: r.iso(29) }];
    await r.watch.tick();
    const e = r.log.entryOf("run_a1");
    expect(e?.failed).toBe(true);
    expect(e?.outcome).toBe("failed");
    expect(e?.key).toBe(K);
    expect(r.queue.get(K)!.comments.some((c) => /without its work log row/.test(c.text))).toBe(true);
    // written once: the next pass writes nothing more
    r.at(35);
    await r.watch.tick();
    expect(r.log.entries("OX-S1")).toHaveLength(1);
    // no second clock: nothing makes a continuations table any more
    expect(r.db.prepare("SELECT name FROM sqlite_master WHERE name = 'work_continuation'").get()).toBeUndefined();
  });

  it("F71: a child run a manager dispatched itself, not through the console's worker launch, gets its failed row when it ends without one", async () => {
    const { tempApp } = await import("./helpers.js");
    const t = tempApp();
    try {
      const m = (await t.call("POST", "/api/milestones", { title: "E5", repo: "/repo", path: "tickets/E5.md", owner: "Sam" })).json;
      const p = (await t.call("POST", "/api/personas", { name: "steward", remit: "work tickets", skills: ["epic-spine"], model: "opus" })).json;
      const a = (await t.call("POST", "/api/assignments", { milestoneId: m.id, personaId: p.id, cadence: { type: "interval", everyMinutes: 120 } })).json;
      const wake = (await t.call("POST", "/api/runs", { assignmentId: a.id, startedAt: new Date().toISOString() })).json;
      const child = (await t.call("POST", "/api/runs", { assignmentId: a.id, parentRunId: wake.id, startedAt: new Date().toISOString(), summary: "E907-S5 step 9, the Epic book" })).json;
      // a step run that reported, its report opening with its objective: the row is still found
      const step = (await t.call("POST", "/api/runs", { assignmentId: a.id, parentRunId: wake.id, startedAt: new Date().toISOString(), summary: "x" })).json;
      t.db.prepare("UPDATE runs SET ended_at = ?, outcome = 'progressed', summary = ? WHERE id = ?").run(new Date().toISOString(), "Objective: Kernel: blueprint step 6 is live (E907-S6)", step.id);
      // it ends with no finishing report of its own (the reconciler closes it): no work log row
      t.db.prepare("UPDATE runs SET ended_at = ?, outcome = 'failed' WHERE id = ?").run(new Date().toISOString(), child.id);
      const log = createWorkLog(t.db);
      expect(log.entryOf(child.id)).toBeUndefined();
      const missing = workerRunsEndedSince(t.db, new Date(Date.now() - 3_600_000).toISOString());
      expect(missing.map((x) => [x.id, x.code]).sort()).toEqual([[child.id, "E907-S5"], [step.id, "E907-S6"]].sort());
      // the top-level wake works no ticket of its own: never on the list
      expect(missing.some((x) => x.id === wake.id)).toBe(false);
      expect(log.writeFailed({ runId: child.id, code: "E907-S5" })?.failed).toBe(true);
      expect(log.writeFailed({ runId: step.id, code: "E907-S6" })?.failed).toBe(true);
      expect(workerRunsEndedSince(t.db, new Date(Date.now() - 3_600_000).toISOString())).toEqual([]);
    } finally {
      t.cleanup();
    }
  });

  it("a run with its own row gets no failed row, and one run has one row", () => {
    const r = rig();
    const w = r.log.write({ runId: "run_w1", code: "OX-S1", key: K, role: "Ticket worker", outcome: "progressed", done: "found three laptops", made: ["https://example.com/laptops"] });
    expect(w.existed).toBe(false);
    expect(r.log.writeFailed({ runId: "run_w1", code: "OX-S1" })).toBeUndefined();
    expect(r.log.write({ runId: "run_w1", code: "OX-S1", role: "x", outcome: "failed", done: "again" }).existed).toBe(true);
    expect(r.log.entries("OX-S1")).toHaveLength(1);
  });

  it("names the ticket a run works, and fills the summary, outcome and evidence from its one row", () => {
    expect(ticketOfRun({ launchTicket: "E907-S3", summary: "anything" })).toBe("E907-S3");
    expect(ticketOfRun({ parentRunId: "run_p", summary: "E907-S5: Epic book live" })).toBe("E907-S5");
    expect(ticketOfRun({ parentRunId: "run_p", summary: "wake: nothing ready" })).toBeUndefined();
    expect(ticketOfRun({ summary: "E907-S5 a top-level wake" })).toBeUndefined();
    // F71: a step run's report opens with its objective, as every report does; its row comes after
    expect(ticketOfRun({ parentRunId: "run_p", summary: "Objective: Kernel: Keep clear priorities: blueprint step 6 is live (E907-S5), card E907-A2 asked" })).toBe("E907-S5");
    expect(ticketOfRun({ parentRunId: "run_p", summaries: ["E907-S6 worker", "Objective: X: done, see E907-S5"] })).toBe("E907-S6");
    expect(ticketOfRun({ parentRunId: "run_p", summary: "Objective: X: nothing named, ask E907-A2" })).toBeUndefined();
    // the dispatch request names the row surest: a report that mentions another row first never moves it
    expect(ticketOfRun({ parentRunId: "run_p", requestId: "E907-S7-run_p", summary: "Objective: X: step 7 live, after OX-S72" })).toBe("E907-S7");
    const f = filledFromLog({ code: "E907-S3", outcome: "progressed", done: "E907-S3 shortlist of three laptops is live", made: ["https://example.com/laptops"], needsHim: null, failed: false });
    expect(f.summary).toBe("E907-S3 shortlist of three laptops is live");
    expect(f.outcomes).toEqual([{ kind: "delivered", text: "shortlist of three laptops is live", row: "E907-S3", link: "https://example.com/laptops" }]);
    expect(f.evidence).toMatch(/^work log \(progressed\): shortlist .* made: https:\/\/example.com\/laptops$/);
    expect(filledFromLog({ code: "E907-S3", outcome: "failed", done: "broke", made: [], needsHim: null, failed: true }).outcomes).toEqual([]);
    expect(linksIn("done, see https://a.example/x. and (https://b.example/y)")).toEqual(["https://a.example/x", "https://b.example/y"]);
  });
});

describe("a worker run's finishing report is its work log row (blueprint step 4)", () => {
  it("the PATCH writes the row once; the summary, outcome and ticket evidence come from it", async () => {
    const { tempApp } = await import("./helpers.js");
    const { migrateWorkerLaunch, saveWorkerLaunch } = await import("../src/cycle/workerLaunch.js");
    const t = tempApp();
    try {
      const m = (await t.call("POST", "/api/milestones", { title: "E5", repo: "/repo", path: "tickets/E5.md", owner: "Sam" })).json;
      const p = (await t.call("POST", "/api/personas", { name: "steward", remit: "work tickets", skills: ["epic-spine"], model: "opus" })).json;
      const a = (await t.call("POST", "/api/assignments", { milestoneId: m.id, personaId: p.id, cadence: { type: "interval", everyMinutes: 120 } })).json;
      const wake = (await t.call("POST", "/api/runs", { assignmentId: a.id, startedAt: new Date().toISOString() })).json;
      const run = async (summary: string) => (await t.call("POST", "/api/runs", { assignmentId: a.id, parentRunId: wake.id, startedAt: new Date().toISOString(), summary })).json;
      migrateWorkerLaunch(t.db);
      const r1 = await run("E907-S3 worker");
      saveWorkerLaunch(t.db, r1.id, { ticket: "E907-S3", title: "three laptops", brief: "b" } as never, new Date().toISOString());
      // the report carries only its work log row: code fills the summary and the outcome from it (older continuation fields are ignored)
      const done = await t.call("PATCH", `/api/runs/${r1.id}`, {
        outcome: "progressed",
        endedAt: new Date().toISOString(),
        workLog: { done: "shortlist live", made: ["https://example.com/laptops"], continuations: [{ role: "Ticket worker", what: "add prices" }] },
      });
      expect(done.status).toBe(200);
      expect(done.json.summary).toBe("E907-S3 shortlist live");
      const log = createWorkLog(t.db);
      const e = log.entryOf(r1.id)!;
      expect(e).toMatchObject({ code: "E907-S3", role: "Ticket worker", outcome: "progressed", failed: false, done: "shortlist live" });
      expect(e.made).toEqual(["https://example.com/laptops"]);
      // a child run a manager dispatched itself (no worker launch) gets its row too: the step 6, 7 and 9 gap
      const r2 = await run("E907-S4 worker");
      const next = await t.call("PATCH", `/api/runs/${r2.id}`, { outcome: "progressed", endedAt: new Date().toISOString(), summary: "E907-S4 prices added https://example.com/prices" });
      expect(next.json.workLog.row).toBeTruthy();
      expect(log.entryOf(r2.id)).toMatchObject({ code: "E907-S4", made: ["https://example.com/prices"] });
      // a second finishing report writes no second row
      await t.call("PATCH", `/api/runs/${r2.id}`, { summary: "E907-S4 again" });
      expect(log.entries("E907-S4")).toHaveLength(1);
    } finally {
      t.cleanup();
    }
  });
});
