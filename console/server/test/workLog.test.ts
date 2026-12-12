import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import type { Ticket } from "../src/tickets/ticketIndex.js";
import { createTicketQueue, type QueueTicket } from "../src/tickets/ticketQueue.js";
import { createTicketWatch } from "../src/tickets/ticketWatch.js";
import { continuationsIn, createWorkLog, linksIn } from "../src/tickets/workLog.js";

/**
 * The blueprint's build step 4 (docs/blueprint/README.md, "nothing gets lost, the work log"): the
 * work log and its continuations. The first test is the probe of replay case F14 (docs/blueprint/replay/cases.json, "A
 * result stayed inside another run"): written red first, then the build.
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

describe("the work log and its continuations (blueprint step 4)", () => {
  it("F14: a run that ends without its work log row cannot pass as done: a failed row and a redo continuation, and the ticket cannot close while it is open", async () => {
    const r = rig();
    r.s.run = { id: "run_a1", alive: true, started: r.iso(0) };
    await r.watch.tick();
    // the run ends with no finishing report: its result stayed inside it
    r.at(30);
    r.s.run = { id: "run_a1", alive: false, started: r.iso(0), ended: r.iso(29) };
    await r.watch.tick();
    const e = r.log.entryOf("run_a1");
    expect(e?.failed).toBe(true);
    expect(e?.outcome).toBe("failed");
    const open = r.log.open("OX-S1");
    expect(open).toHaveLength(1);
    expect(open[0].role).toBe("Ticket worker");
    expect(r.queue.get(K)!.comments.some((c) => /without its work log row/.test(c.text))).toBe(true);
    // the row is closed while the redo is open: it is reopened, never passed as done
    r.at(40);
    r.s.tickets = [tk({ state: "done", status: "done (no confirm: covered)", last_moved: "2026-12-12T08:40Z" })];
    await r.watch.tick();
    expect(r.s.reopened).toHaveLength(1);
    expect(r.s.reopened[0].why).toMatch(/continuation .*open/);
    // only once per pass of the same close
    r.at(45);
    await r.watch.tick();
    expect(r.s.reopened).toHaveLength(1);
  });

  it("a run with its own row gets no failed row; its continuation closes only on a row of that role on the same ticket", () => {
    const r = rig();
    const w = r.log.write({
      runId: "run_w1",
      code: "OX-S1",
      key: K,
      role: "Ticket worker",
      outcome: "progressed",
      done: "found three laptops",
      made: ["https://example.com/laptops"],
      continuations: [{ role: "Card packager", what: "pack the card", dueInMin: 30 }],
    });
    expect(w.opened).toHaveLength(1);
    expect(r.log.writeFailed({ runId: "run_w1", code: "OX-S1" })).toBeUndefined();
    // another worker run does not close the packager's continuation
    r.log.write({ runId: "run_w2", code: "OX-S1", role: "Ticket worker", outcome: "progressed", done: "more" });
    expect(r.log.open("OX-S1")).toHaveLength(1);
    // a packager row on another ticket does not either
    r.log.write({ runId: "run_p0", code: "OX-S2", role: "Card packager", outcome: "progressed", done: "other card" });
    expect(r.log.open("OX-S1")).toHaveLength(1);
    // the packager's own row on this ticket does
    const p = r.log.write({ runId: "run_p1", code: "OX-S1", role: "card packager", outcome: "progressed", done: "card packed" });
    expect(p.closed).toEqual([w.opened[0].id]);
    expect(r.log.open("OX-S1")).toHaveLength(0);
    expect(r.log.continuations("OX-S1")[0].doneBy).toBe("run_p1");
    // one row per run: a second write changes nothing
    expect(r.log.write({ runId: "run_p1", code: "OX-S1", role: "x", outcome: "failed", done: "again" }).existed).toBe(true);
  });

  it("a late continuation is restarted once, then goes to the objective manager, then to him", async () => {
    const r = rig();
    // the row waits on his answer: no step clock of the queue's own, only the continuation's
    r.s.tickets = [tk({ state: "waiting", status: "waiting (on E907-A1, his answer)" })];
    await r.watch.tick();
    r.log.write({ runId: "run_w1", code: "OX-S1", key: K, role: "Ticket worker", outcome: "progressed", done: "step one", continuations: [{ role: "Ticket worker", what: "send the shortlist", dueInMin: 60 }] });
    r.s.run = { id: "run_w1", alive: false, started: r.iso(0), ended: r.iso(1) };
    r.at(61);
    await r.watch.tick();
    expect(r.s.queued).toEqual([K]); // restarted once
    expect(r.log.open("OX-S1")[0].escalated).toBe(1);
    r.at(61 + 241);
    await r.watch.tick();
    const mgr = r.s.woke.filter((w) => /continuation/.test(w.text));
    expect(mgr).toHaveLength(1);
    expect(mgr[0].text).toMatch(/objective manager/);
    expect(r.s.queued).toEqual([K]); // never a second restart
    r.at(61 + 241 + 241);
    await r.watch.tick();
    const t = r.queue.get(K)!;
    expect(t.deadAt).toBeTruthy();
    expect(t.stuckWhy).toMatch(/^continuation-late:/);
    // nothing further once it reached him
    r.at(61 + 241 * 3);
    await r.watch.tick();
    expect(r.s.woke.filter((w) => /continuation/.test(w.text))).toHaveLength(1);
    expect(r.log.open("OX-S1")[0].escalated).toBe(3);
  });

  it("reads links and continuation lines from a run's report", () => {
    expect(linksIn("done, see https://a.example/x. and (https://b.example/y)")).toEqual(["https://a.example/x", "https://b.example/y"]);
    expect(continuationsIn("E907-S3 built it; continuation: Card packager — pack the card (due 2026-12-12T12:00Z)")).toEqual([
      { role: "Card packager", what: "pack the card", due: "2026-12-12T12:00Z" },
    ]);
  });
});

describe("a worker run's finishing report is its work log row (blueprint step 4)", () => {
  it("the PATCH writes the row from the report, opens its continuations, and the next worker row of that role closes them", async () => {
    const { tempApp } = await import("./helpers.js");
    const { migrateWorkerLaunch, saveWorkerLaunch } = await import("../src/cycle/workerLaunch.js");
    const t = tempApp();
    try {
      const m = (await t.call("POST", "/api/milestones", { title: "E5", repo: "/repo", path: "tickets/E5.md", owner: "Sam" })).json;
      const p = (await t.call("POST", "/api/personas", { name: "steward", remit: "work tickets", skills: ["epic-spine"], model: "opus" })).json;
      const a = (await t.call("POST", "/api/assignments", { milestoneId: m.id, personaId: p.id, cadence: { type: "interval", everyMinutes: 120 } })).json;
      const wake = (await t.call("POST", "/api/runs", { assignmentId: a.id, startedAt: new Date().toISOString() })).json;
      const run = async () => (await t.call("POST", "/api/runs", { assignmentId: a.id, parentRunId: wake.id, startedAt: new Date().toISOString(), summary: "E907-S3 worker" })).json;
      migrateWorkerLaunch(t.db);
      const r1 = await run();
      saveWorkerLaunch(t.db, r1.id, { ticket: "E907-S3", title: "three laptops", brief: "b" } as never, new Date().toISOString());
      const done = await t.call("PATCH", `/api/runs/${r1.id}`, {
        outcome: "progressed",
        endedAt: new Date().toISOString(),
        summary: "E907-S3 shortlist live at https://example.com/laptops",
        workLog: { continuations: [{ role: "Ticket worker", what: "add prices", dueInMin: 60 }] },
      });
      expect(done.status).toBe(200);
      expect(done.json.workLog.opened).toHaveLength(1);
      const log = createWorkLog(t.db);
      const e = log.entryOf(r1.id)!;
      expect(e).toMatchObject({ code: "E907-S3", role: "Ticket worker", outcome: "progressed", failed: false });
      expect(e.made).toEqual(["https://example.com/laptops"]);
      expect(log.open("E907-S3")).toHaveLength(1);
      const r2 = await run();
      saveWorkerLaunch(t.db, r2.id, { ticket: "E907-S3", title: "three laptops", brief: "b" } as never, new Date().toISOString());
      const next = await t.call("PATCH", `/api/runs/${r2.id}`, { outcome: "progressed", endedAt: new Date().toISOString(), summary: "E907-S3 prices added" });
      expect(next.json.workLog.closed).toEqual(done.json.workLog.opened);
      expect(log.open("E907-S3")).toHaveLength(0);
    } finally {
      t.cleanup();
    }
  });
});
