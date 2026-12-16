import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { ownerName, setIdentity } from "../src/identity.js";
import type { Ticket } from "../src/tickets/ticketIndex.js";
import { createTicketQueue, type QueueTicket } from "../src/tickets/ticketQueue.js";
import { createTicketWatch, waitsOnHimOf, type CardSeen } from "../src/tickets/ticketWatch.js";

/**
 * E948-S294 (the owner, 7 Dec: "there is some guy that is owning the ticket ... making sure it doesn't disappear"): the
 * watcher moves each ticket to the state its row, his inbox and the runs show, and acts on every missed deadline.
 */
const T0 = Date.parse("2026-12-07T20:00:00Z");
const tk = (p: Partial<Ticket> = {}): Ticket => ({
  repo: "one-offs",
  id: "OX-S1",
  world: null,
  epic: null,
  spine: "docs/spines/root.md",
  // another row's default title names its own row only, so the topic matcher (E948-S294) sees two different asks
  title: p.id && p.id !== "OX-S1" ? `URGENT: job ${p.id.toLowerCase()} (request vn_28d7b08a)` : "URGENT: three light laptops (request vn_28d7b08a)",
  state: "ready",
  status: "ready",
  owner: "Ticket worker",
  dispatched: 0,
  lease_until: null,
  kr: [],
  his_words: [],
  made: "2026-12-07T20:00Z",
  last_moved: "2026-12-07T20:00Z",
  link: null,
  next: null,
  why: null,
  ...p,
});

function rig(start = T0, topicOf?: (r: { title: string }) => string, inScope?: (t: Ticket) => boolean) {
  const db = openDb(":memory:");
  let now = start;
  const clock = () => new Date(now);
  const queue = createTicketQueue(db, { now: clock, ...(topicOf ? { topicOf } : {}) });
  const s = {
    tickets: [tk()] as Ticket[],
    cards: new Map<string, CardSeen>(),
    run: undefined as { id: string; alive: boolean } | undefined,
    queued: [] as string[],
    refreshed: [] as string[],
    woke: [] as { id: string; text: string; key: string }[],
  };
  const watch = createTicketWatch({
    queue,
    tickets: () => s.tickets,
    cards: async () => s.cards,
    runOf: () => s.run,
    queueRow: async (t: QueueTicket) => void s.queued.push(t.id),
    refresh: async (t: QueueTicket) => void s.refreshed.push(t.id),
    wake: async (t: QueueTicket, text: string, key: string) => void s.woke.push({ id: t.id, text, key }),
    now: clock,
    ...(inScope ? { inScope } : {}),
  });
  // deadline actions run behind the pass; the rig waits for them so each step reads what they did
  const tick = watch.tick;
  watch.tick = async () => {
    const rep = await tick();
    await watch.settled();
    return rep;
  };
  return { db, queue, watch, s, at: (min: number) => (now = start + min * 60_000) };
}
const K = "one-offs/OX-S1";

describe("the ticket watcher (E948-S294)", () => {
  it("files a ticket carrying his request, urgent from its title, and leaves rows that carry none", async () => {
    const r = rig();
    r.s.tickets.push(tk({ id: "OX-S9", title: "Tidy the docs" }));
    const rep = await r.watch.tick();
    expect(rep.checked).toBe(1);
    expect(r.queue.get(K)).toMatchObject({ urgency: "urgent", state: "received", requestIds: ["vn_28d7b08a"], filedAt: "2026-12-07T20:00:00.000Z" });
    expect(r.queue.get("one-offs/OX-S9")).toBeUndefined();
    expect(r.watch.last()).toEqual(rep);
  });

  it("cost (his vn_a58b7ba9, 'every minute seems super heavy'): each tick is timed; the cost line reads the last ticks, no LLM call", async () => {
    const r = rig();
    expect(r.watch.cost()).toMatchObject({ ticks: 0, avgMs: 0, maxMs: 0, coreSharePct: 0, llmCalls: 0 });
    const a = await r.watch.tick();
    await r.watch.tick();
    expect(typeof a.ms).toBe("number");
    const c = r.watch.cost(60_000);
    expect(c).toMatchObject({ ticks: 2, llmCalls: 0, since: a.at });
    expect(c.maxMs).toBeGreaterThanOrEqual(c.avgMs);
    expect(c.coreSharePct).toBeLessThan(1);
  });

  it("received past 1 minute: queues a worker again; the third miss goes on the stuck list and wakes the manager once", async () => {
    const r = rig();
    await r.watch.tick();
    r.at(2);
    expect((await r.watch.tick()).retried).toBe(1);
    expect(r.s.queued).toEqual([K]);
    r.at(4);
    await r.watch.tick();
    r.at(6);
    const rep = await r.watch.tick();
    expect(rep.dead).toBe(1);
    expect(r.s.queued).toEqual([K, K]);
    expect(r.s.woke).toHaveLength(1);
    expect(r.s.woke[0].text).toMatch(/OX-S1 in one-offs .*stuck: waiting for a worker for 6 minutes.*missed its deadline 3 times/);
    expect(r.s.woke[0].text).toMatch(/Write the stall on the row in its spine \(docs\/spines\/root\.md\)/);
    r.at(30);
    await r.watch.tick();
    expect(r.s.woke).toHaveLength(1);
  });

  it("working past its deadline: a live run gets no second worker; an ended run is queued again", async () => {
    const r = rig();
    r.s.tickets = [tk({ state: "active", status: "active", owner: "run_1 — lease until 2026-12-07T20:10Z" })];
    r.s.run = { id: "run_1", alive: true };
    await r.watch.tick();
    expect(r.queue.get(K)).toMatchObject({ state: "working", owner: "run_1", leaseUntil: "2026-12-07T20:10Z" });
    r.at(17);
    expect((await r.watch.tick()).retried).toBe(1);
    expect(r.s.queued).toEqual([]);
    r.s.run = { id: "run_1", alive: false };
    r.at(33);
    await r.watch.tick();
    expect(r.s.queued).toEqual([K]);
  });

  it("a normal row on `monitoring (until <date>)` runs no step clock before its date; an urgent one keeps it", async () => {
    const r = rig();
    const wait = "monitoring (until 2026-12-10T12:00Z: he said he will label 10)";
    r.s.tickets = [tk({ title: "Correct automated actions: keep the reader running", his_words: ["Impossible to understand (vn_28d7b08a)"], state: "monitoring", status: wait })];
    await r.watch.tick();
    expect(r.queue.get(K)).toMatchObject({ state: "snoozed", snoozedUntil: "2026-12-10T12:00Z" });
    r.at(24 * 60);
    expect((await r.watch.tick()).retried).toBe(0);
    expect(r.s.queued).toEqual([]);
    // the date passed: back to working on a fresh clock, and a missed deadline then queues a worker as before
    r.at(3 * 24 * 60);
    await r.watch.tick();
    expect(r.queue.get(K)!.state).toBe("working");
    r.at(3 * 24 * 60 + 201);
    await r.watch.tick();
    expect(r.s.queued).toEqual([K]);

    const u = rig();
    u.s.tickets = [tk({ state: "monitoring", status: wait })];
    await u.watch.tick();
    expect(u.queue.get(K)!.state).toBe("working");
  });

  it("a normal row waiting on his ask or his stop runs no clock and never reaches the stuck list; urgent keeps it", async () => {
    // the 11 Dec health check: six rows waiting on his asks or his posting stop sat 54 to 65 h on the stuck list,
    // "working" on a 200-minute clock no worker could meet
    const r = rig();
    const wait = "waiting (on his ask EPIC-925-A2: paid unblocker or a Mac-list sync)";
    r.s.tickets = [tk({ title: "Sync a new site", his_words: ["What you are doing does not work (vn_28d7b08a)"], state: "waiting", status: wait })];
    await r.watch.tick();
    expect(r.queue.get(K)).toMatchObject({ state: "snoozed", attempts: 0 });
    expect(r.queue.get(K)!.snoozedUntil).toBeUndefined();
    r.at(3 * 24 * 60);
    const rep = await r.watch.tick();
    expect([rep.retried, rep.dead, r.s.queued.length, r.s.woke.length]).toEqual([0, 0, 0, 0]);
    // its row moves (a worker starts): back to working on a fresh clock
    r.s.tickets = [tk({ title: "Sync a new site", his_words: ["What you are doing does not work (vn_28d7b08a)"], state: "active", status: "active" })];
    await r.watch.tick();
    expect(r.queue.get(K)).toMatchObject({ state: "working", attempts: 0 });

    // urgent with no ask of his to answer keeps its clock
    const u = rig();
    u.s.tickets = [tk({ state: "waiting", status: "waiting (waits on him lifting his 7 Dec posting stop)" })];
    await u.watch.tick();
    expect(u.queue.get(K)!.state).toBe("working");
  });

  it("an urgent row waiting on his ask code is answered in his inbox: in_inbox at once, off the clock", async () => {
    // 11 Dec: his note answered by an ask 3 min later, yet "working" 40 h, on the stuck list, read late and lost
    const r = rig();
    await r.watch.tick();
    expect(r.queue.get(K)!.state).toBe("received");
    r.s.tickets = [tk({ state: "active", status: "active" })];
    r.at(1);
    await r.watch.tick();
    expect(r.queue.get(K)!.state).toBe("working");
    r.s.tickets = [tk({ state: "waiting", status: "waiting (on his ask E908-A8: his press in the payments tool)" })];
    r.at(4);
    await r.watch.tick();
    expect(r.queue.get(K)).toMatchObject({ state: "in_inbox", inboxAt: new Date(T0 + 4 * 60_000).toISOString() });
    expect(r.queue.events(K).at(-1)).toMatchObject({ from: "working", to: "in_inbox", why: "its row waits on his ask E908-A8, in his inbox" });
    r.at(3 * 24 * 60);
    const rep = await r.watch.tick();
    expect([rep.retried, rep.dead, r.s.queued.length, r.s.woke.length]).toEqual([0, 0, 0, 0]);
    // a worker running on it keeps it in work
    const w = rig();
    w.s.tickets = [tk({ state: "waiting", status: "waiting (on his ask E908-A8)" })];
    w.s.run = { id: "run_x", alive: true };
    await w.watch.tick();
    expect(w.queue.get(K)!.state).toBe("working");
  });

  it("what a waiting row waits on, read from its status", () => {
    const of = (status: string) => waitsOnHimOf({ state: status.split(" ")[0]!, status });
    expect(of("waiting (waits on EPIC-904-A3: the walking call video he films)")).toBe("EPIC-904-A3");
    expect(of("blocked (waits on home-repo/E908-A8: he connects his SIM)")).toBe("E908-A8");
    expect(of("waiting (waits on him lifting his 7 Dec posting stop)")).toBe("his answer");
    expect(of("monitoring (waits on his stop of all posting, next check 2026-12-09T08:00Z)")).toBe("his answer");
    expect(of("waiting (on E905-S14, the team's own build)")).toBeUndefined();
    expect(of("active (EPIC-925-A2 answered)")).toBeUndefined();
    expect(of("monitoring (until 2026-12-10T12:00Z: he said he will label 10)")).toBeUndefined();
    // a status that names the owner (the neutral "the owner" names no one, so "the" never counts)
    expect(of("blocked (the release waits on the build)")).toBeUndefined();
    const was = ownerName();
    setIdentity({ owner: "Sam Rivera" });
    try {
      expect(of("blocked (waits on Sam lifting the stop)")).toBe("his answer");
    } finally {
      setIdentity({ owner: was });
    }
  });

  it("a plain waits word takes its ask code from Depends On", () => {
    // Status plain `blocked`, its ask only in Depends On (the index keeps a JSON list)
    expect(waitsOnHimOf({ state: "blocked", status: "blocked", deps: '["EPIC-907-A1"]' })).toBe("EPIC-907-A1");
    expect(waitsOnHimOf({ state: "blocked", status: "blocked", deps: "EPIC-907-A1" })).toBe("EPIC-907-A1");
    // a row, not an ask, waits on the team
    expect(waitsOnHimOf({ state: "blocked", status: "blocked", deps: '["E907-S3"]' })).toBeUndefined();
    // the status's own ask code still wins, and a row not waiting never reads deps
    expect(waitsOnHimOf({ state: "waiting", status: "waiting (waits on E907-A2)", deps: '["EPIC-907-A1"]' })).toBe("E907-A2");
    expect(waitsOnHimOf({ state: "ready", status: "ready", deps: '["EPIC-907-A1"]' })).toBeUndefined();
    expect(waitsOnHimOf({ state: "blocked", status: "blocked", deps: null })).toBeUndefined();
  });

  it("answer_ready past 4 minutes refreshes its checkout; in_inbox stops the clock and stamps inbox_at once", async () => {
    const r = rig();
    r.s.tickets = [tk({ state: "review", status: "review" })];
    await r.watch.tick();
    expect(r.queue.get(K)!.state).toBe("answer_ready");
    r.at(21);
    await r.watch.tick();
    expect(r.s.refreshed).toEqual([K]);
    r.s.cards.set(K, { id: "rv_1", link: "https://x.example/p", inInbox: true });
    r.at(22);
    await r.watch.tick();
    expect(r.queue.get(K)).toMatchObject({ state: "in_inbox", cardId: "rv_1", cardLink: "https://x.example/p", inboxAt: new Date(T0 + 22 * 60_000).toISOString() });
    expect(r.queue.get(K)!.deadlineAt).toBeUndefined();
    r.at(60);
    expect((await r.watch.tick()).retried).toBe(0);
    expect(r.queue.get(K)!.inboxAt).toBe(new Date(T0 + 22 * 60_000).toISOString());
  });

  it("a request of his filed on another world's row is followed to his inbox, never left at received", async () => {
    // filed by the desk, its card reached him in 25 minutes, yet the watcher skipped its row (another world, not the
    // home world) and read it lost after three retries
    const home = (t: Ticket) => !t.world || t.world === "home";
    const r = rig(T0, undefined, home);
    const ix = tk({ repo: "fleet", id: "E907-S3", world: "fleet", title: "URGENT: his laptop app cannot reach the servers (request dx_00000003)" });
    r.s.tickets = [ix, tk({ repo: "fleet", id: "E907-S4", world: "fleet", title: "URGENT: another world's own row (request dx_00000004)" })];
    r.queue.file({ repo: "fleet", code: "E907-S3", title: ix.title!, urgent: true, requestIds: ["dx_00000003"] });
    await r.watch.tick();
    expect(r.queue.get("fleet/E907-S4")).toBeUndefined(); // the scope still decides what is filed
    r.s.tickets[0] = { ...ix, state: "review", status: "review" };
    r.at(5);
    await r.watch.tick();
    expect(r.queue.get("fleet/E907-S3")!.state).toBe("answer_ready");
    r.s.cards.set("fleet/E907-S3", { id: "rv_9", inInbox: true });
    r.at(6);
    await r.watch.tick();
    expect(r.queue.get("fleet/E907-S3")).toMatchObject({ state: "in_inbox", inboxAt: new Date(T0 + 6 * 60_000).toISOString() });
  });

  it("closes a ticket whose row closed, or whose row is gone from the index", async () => {
    const r = rig();
    r.s.tickets.push(tk({ id: "OX-S2" }));
    await r.watch.tick();
    r.at(20);
    r.s.tickets = [tk({ state: "done", status: "done" })];
    await r.watch.tick();
    expect(r.queue.get(K)!.state).toBe("closed");
    expect(r.queue.get("one-offs/OX-S2")!.state).toBe("closed");
    expect(r.queue.events("one-offs/OX-S2").at(-1)?.why).toBe("row gone");
  });

  it("a TEST row never wakes a manager", async () => {
    const r = rig();
    r.s.tickets = [tk({ id: "T990-C7", title: "URGENT: TEST canary 2026-12-07T20:00Z: a made-up urgent request" })];
    await r.watch.tick();
    const C = "one-offs/T990-C7";
    expect(r.queue.get(C)!.test).toBe(true);
    for (const m of [2, 4, 6, 8]) {
      r.at(m);
      await r.watch.tick();
    }
    expect(r.queue.get(C)!.deadAt).toBeDefined();
    expect(r.s.queued).toEqual([C, C]);
    expect(r.s.woke).toEqual([]);
  });

  it("a ticket dropped from the table is rebuilt by the next tick with the same urgency (title or card label)", async () => {
    const r = rig();
    r.s.tickets = [tk(), tk({ id: "OX-S3", title: "Phones list", his_words: ["get me a phone list"], state: "review", status: "review" })];
    r.s.cards.set("one-offs/OX-S3", { id: "rv_3", inInbox: true, urgent: true });
    await r.watch.tick();
    expect(r.queue.get("one-offs/OX-S3")).toMatchObject({ urgency: "urgent", state: "in_inbox", hisWords: "get me a phone list" });
    r.db.exec("DROP TABLE ticket_queue");
    const again = createTicketQueue(r.db, { now: () => new Date(T0) });
    expect(again.get(K)).toBeUndefined();
    await r.watch.tick();
    expect(again.get(K)!.urgency).toBe("urgent");
    expect(again.get("one-offs/OX-S3")!.urgency).toBe("urgent");
  });

  it("a held card that reached him past its hold: the gate's findings go on the ticket once", async () => {
    const r = rig();
    r.s.cards.set(K, { id: "rv_1", inInbox: true, landed: "Reached you before its check passed, so it comes to you as it is. The check found: no screenshot" });
    await r.watch.tick();
    r.at(1);
    await r.watch.tick();
    expect(r.queue.get(K)!.comments).toEqual([expect.objectContaining({ by: "review gate", text: expect.stringMatching(/no screenshot/) })]);
  });

  it("one bad ticket never stops the pass", async () => {
    const r = rig();
    r.s.tickets.push(tk({ id: "OX-S4" }));
    await r.watch.tick();
    r.at(2);
    let n = 0;
    const w = createTicketWatch({ queue: r.queue, tickets: () => r.s.tickets, cards: async () => new Map(), runOf: () => undefined, queueRow: async () => { if (n++ === 0) throw new Error("boom"); }, refresh: async () => {}, wake: async () => {}, now: () => new Date(T0 + 2 * 60_000) });
    const rep = await w.tick();
    expect(rep.retried).toBe(2);
    await w.settled(); // the relaunches ran behind the pass: the failed one shows on the next report
    expect(w.cost().actions).toMatchObject({ done: 2, waiting: 0 });
    expect((await w.tick()).errors).toEqual([expect.stringMatching(/^one-offs\/OX-S\d: boom$/)]);
  });

  it("a slow relaunch runs behind the pass, never inside it, and is not tried twice while it runs", async () => {
    const r = rig();
    await r.watch.tick();
    let release!: () => void;
    const hold = new Promise<void>((ok) => (release = ok));
    let calls = 0;
    let t = T0 + 2 * 60_000;
    const w = createTicketWatch({ queue: r.queue, tickets: () => r.s.tickets, cards: async () => new Map(), runOf: () => undefined, queueRow: () => (calls++, hold), refresh: async () => {}, wake: async () => {}, now: () => new Date(t) });
    const rep = await w.tick(); // returns while the launch still waits
    expect(rep.retried).toBe(1);
    expect(w.cost().actions.waiting).toBe(1);
    t += 2 * 60_000;
    expect((await w.tick()).retried).toBe(0); // its deadline passed again, but its launch still runs
    release();
    await w.settled();
    expect(calls).toBe(1);
    expect(w.cost().actions).toMatchObject({ done: 1, waiting: 0 });
  });

  it("a row folded into a ticket by its topic is read there: the ticket stands at its least advanced open row", async () => {
    const r = rig(T0, (x) => (/phone/i.test(x.title) ? "phone" : ""));
    r.s.tickets = [tk({ title: "URGENT: phone list", state: "review", status: "review" })];
    await r.watch.tick();
    r.s.cards.set(K, { id: "rv_1", inInbox: true });
    r.s.tickets.push(tk({ id: "OX-S2", title: "URGENT: phone stock", made: "2026-12-07T20:01Z" }));
    r.at(2);
    await r.watch.tick();
    expect(r.queue.list({ test: true })).toHaveLength(1);
    expect(r.queue.get(K)).toMatchObject({ rounds: 1, also: ["one-offs/OX-S2"] });
    r.at(3);
    await r.watch.tick();
    expect(r.queue.get(K)!.state).toBe("received"); // the new round is not started yet
    r.s.tickets[1] = tk({ id: "OX-S2", title: "URGENT: phone stock", state: "done", status: "done" });
    r.at(4);
    await r.watch.tick();
    expect(r.queue.get(K)!.state).toBe("in_inbox");
    r.s.tickets[0] = tk({ state: "done", status: "done" });
    r.s.cards.clear();
    r.at(5);
    await r.watch.tick();
    expect(r.queue.get(K)!.state).toBe("closed");
  });

  it("a deadline retry on a ticket whose own row closed works its open folded row, never the closed one", async () => {
    const r = rig(T0, (x) => (/phone/i.test(x.title) ? "phone" : ""));
    const codes: string[] = [];
    const w = createTicketWatch({ queue: r.queue, tickets: () => r.s.tickets, cards: async () => new Map(), runOf: () => undefined, queueRow: async (t) => void codes.push(t.code), refresh: async () => {}, wake: async () => {}, now: () => new Date(Date.now()) });
    r.s.tickets = [tk({ title: "URGENT: phone list", state: "review", status: "review" })];
    await r.watch.tick();
    r.s.cards.set(K, { id: "rv_1", inInbox: true });
    r.s.tickets.push(tk({ id: "OX-S2", title: "URGENT: phone stock", made: "2026-12-07T20:01Z" }));
    r.at(2);
    await r.watch.tick();
    r.s.tickets[0] = tk({ title: "URGENT: phone list", state: "done (no confirm: moved)", status: "done (no confirm: moved)" });
    r.s.cards.clear();
    r.at(3);
    await r.watch.tick();
    expect(r.queue.get(K)).toMatchObject({ state: "received", also: ["one-offs/OX-S2"] });
    const due = Date.parse(r.queue.get(K)!.deadlineAt ?? r.queue.get(K)!.dueAt) + 60_000;
    const vi = await import("vitest");
    vi.vi.useFakeTimers({ now: due, toFake: ["Date"] });
    try {
      await w.tick();
      await w.settled();
    } finally {
      vi.vi.useRealTimers();
    }
    expect(codes).toEqual(["OX-S2"]);
  });

  it("follow-up rows are never folded by the watcher: each keeps its ticket until a judge folds it", async () => {
    const r = rig();
    r.s.tickets = [
      tk({ id: "OX-S21", title: "URGENT: more phone options (follow-up of OX-S20)", made: "2026-12-07T19:50Z" }),
      tk({ id: "OX-S20", title: "URGENT: alternatives to the POCO X8 Pro Max he can buy in Milan", made: "2026-12-07T19:40Z" }),
    ];
    await r.watch.tick();
    expect(r.queue.list().map((t) => t.id).sort()).toEqual(["one-offs/OX-S20", "one-offs/OX-S21"]);
    expect(r.queue.summary().possibleSameTopic).toEqual([["one-offs/OX-S20", "one-offs/OX-S21"]]);
    // a judge folds; the next ticks read the folded row on the ticket it went into, never reopen its own
    r.queue.fold("one-offs/OX-S21", "one-offs/OX-S20", "desk");
    r.at(1);
    await r.watch.tick();
    expect(r.queue.list({ open: true }).map((t) => t.id)).toEqual(["one-offs/OX-S20"]);
    expect(r.queue.get("one-offs/OX-S20")).toMatchObject({ rounds: 1, also: ["one-offs/OX-S21"] });
  });

  it("import clock: a back-filled row filed hours ago starts a fresh clock for its step; its due time stays honest", async () => {
    const r = rig();
    r.s.tickets = [tk({ made: "2026-12-05T09:00Z", last_moved: "2026-12-07T19:00Z", state: "active", status: "active", owner: "Ticket worker" })];
    r.s.run = { id: "run_9", alive: true };
    const rep = await r.watch.tick();
    const q = r.queue.get(K)!;
    expect(q.state).toBe("working");
    expect(q.deadlineAt).toBe(new Date(T0 + 15 * 60_000).toISOString());
    expect(q.dueAt).toBe("2026-12-05T09:20:00.000Z");
    expect(r.queue.events(K).map((e) => e.why)).toEqual(["imported", "imported"]);
    expect(rep.retried).toBe(0);
    expect(r.s.queued).toEqual([]);
    // a later step reached past its filing clock still gets at least a minute
    r.s.tickets = [tk({ made: "2026-12-05T09:00Z", state: "review", status: "review" })];
    r.at(1);
    await r.watch.tick();
    expect(r.queue.get(K)!.deadlineAt).toBe(new Date(T0 + 2 * 60_000).toISOString());
  });

  it("lease guard: a working row whose own lease runs on gets no new worker; the try still counts", async () => {
    const r = rig();
    r.s.tickets = [tk({ state: "active", status: "active", owner: "a T3 thread — lease until 2026-12-07T22:00Z" })];
    await r.watch.tick();
    expect(r.queue.get(K)).toMatchObject({ state: "working", leaseUntil: "2026-12-07T22:00Z" });
    r.at(17);
    expect((await r.watch.tick()).retried).toBe(1);
    expect(r.s.queued).toEqual([]);
    expect(r.queue.get(K)!.attempts).toBe(1);
    r.s.tickets = [tk({ state: "active", status: "active", owner: "a T3 thread — lease until 2026-12-07T20:30Z" })];
    r.at(33);
    await r.watch.tick();
    expect(r.s.queued).toEqual([K]);
  });

  it("wake cap: at most 2 stuck-list wakes a tick, the rest on the next tick, urgent first", async () => {
    const r = rig();
    r.s.tickets = ["OX-S1", "OX-S2", "OX-S3"].map((id) => tk({ id }));
    r.s.tickets.push(tk({ id: "OX-S4", title: "A list", his_words: ["get me a list"] }));
    await r.watch.tick();
    for (const m of [11, 22, 33]) {
      r.at(m);
      await r.watch.tick();
    }
    expect(r.queue.list().filter((q) => q.deadAt)).toHaveLength(4);
    // the stuck-list wakes (a late start on an urgent ticket is woken apart, once a round: test/ticketSweep.test.ts)
    const stuck = () => r.s.woke.filter((w) => /is stuck:/.test(w.text));
    expect(stuck().map((w) => w.id)).toEqual(["one-offs/OX-S1", "one-offs/OX-S2"]);
    r.at(34);
    expect((await r.watch.tick()).woken).toBe(2);
    expect(stuck().map((w) => w.id).slice(2)).toEqual(["one-offs/OX-S3", "one-offs/OX-S4"]);
    r.at(35);
    await r.watch.tick();
    expect(stuck()).toHaveLength(4);
  });

  it("a card he snoozed waits by his choice: snoozed until its date, no deadline, no retry, no stuck list, then back on a fresh clock", async () => {
    // 7 Dec: the owner snoozed a card until 31 Dec and the stuck list still flagged it ("3 deadlines missed")
    const r = rig();
    r.s.tickets = [tk({ state: "review", status: "review" })];
    for (let m = 0; m <= 60; m += 5) {
      r.at(m);
      await r.watch.tick();
    }
    expect(r.queue.get(K)).toMatchObject({ state: "answer_ready" });
    expect(r.queue.get(K)!.deadAt).toBeDefined();
    const woke = r.s.woke.length;
    r.s.tickets = [tk({ state: "review", status: "review — snoozed until: 2026-12-31T16:14Z" })];
    r.at(61);
    await r.watch.tick();
    const q = r.queue.get(K)!;
    expect(q).toMatchObject({ state: "snoozed", snoozedUntil: "2026-12-31T16:14Z", attempts: 0 });
    expect(q.deadlineAt).toBeUndefined();
    expect(q.deadAt).toBeUndefined();
    expect(q.staleSince).toBeUndefined();
    r.at(24 * 60);
    const rep = await r.watch.tick();
    expect(rep.retried).toBe(0);
    expect(r.s.woke).toHaveLength(woke);
    expect(r.queue.unwoken()).toEqual([]);
    expect(r.queue.summary(new Date(T0 + 24 * 3_600_000)).staleNow).toBe(0);
    // the snooze ends (his press took it off): back to its row's state, a fresh step clock
    r.s.tickets = [tk({ state: "review", status: "review" })];
    r.at(24 * 60 + 1);
    await r.watch.tick();
    const b = r.queue.get(K)!;
    expect(b).toMatchObject({ state: "answer_ready", attempts: 0 });
    expect(b.snoozedUntil).toBeUndefined();
    expect(Date.parse(b.deadlineAt!)).toBe(T0 + (24 * 60 + 1 + 4) * 60_000);
  });

  it("a snooze whose date has passed counts as no snooze", async () => {
    const r = rig();
    r.s.tickets = [tk({ state: "review", status: "review — snoozed until: 2026-12-01" })];
    await r.watch.tick();
    expect(r.queue.get(K)).toMatchObject({ state: "answer_ready" });
  });
});

describe("a follow-up row folded in by its request alone is split off", () => {
  it("the parent's card stays in his inbox; the row naming its own requirement gets its own ticket", async () => {
    // follow-ups of one card note folded into the parent by the request id alone, and the parent read "received"
    const r = rig(T0, () => "audit");
    r.s.tickets = [tk({ title: "Audit (request vn_0b0b0b02)", state: "review", status: "review", his_words: ["vn_0b0b0b02"] })];
    r.s.cards.set(K, { id: "rv_1", inInbox: true } as CardSeen);
    await r.watch.tick();
    expect(r.queue.list().map((t) => [t.id, t.topic, t.state])).toEqual([[K, "audit", "in_inbox"]]);
    r.queue.file({ repo: "one-offs", code: "OX-S2", title: "One measured fact per step (request vn_0b0b0b02)", urgent: false });
    expect(r.queue.get(K)!.also).toEqual(["one-offs/OX-S2"]);
    r.s.tickets.push(tk({ id: "OX-S2", title: "One measured fact per step (request vn_0b0b0b02)", req: "R12", his_words: ["vn_0b0b0b02"] }));
    r.at(2);
    const rep = await r.watch.tick();
    expect(rep.swept.split).toBe(1);
    expect(r.queue.get(K)).toMatchObject({ state: "in_inbox", also: [] });
    expect(r.queue.get(K)!.comments.some((c) => /Split off OX-S2: it names R12/.test(c.text))).toBe(true);
  });

  it("a requirement's ticket lets go of a row that names no requirement, folded in by its request id alone", async () => {
    // 15 Dec: a card notes reader row sat on the R12 ticket by his request id and held it "working"
    // the Librarian: the R12 row by its requirement, the no-req row by the open ticket holding its request
    const topicOf = (x: { title: string }) => (/vn_0b0b0b03/.test(x.title) ? "req:R12" : "");
    const r = rig(T0, topicOf);
    r.s.tickets = [tk({ title: "One measured fact per step (request vn_0b0b0b03)", req: "R12", state: "active", status: "active", his_words: ["vn_0b0b0b03"] })];
    await r.watch.tick();
    r.queue.file({ repo: "one-offs", code: "OX-S2", title: "Card notes reader, same note (request vn_0b0b0b03)", urgent: false });
    expect(r.queue.get(K)!.also).toEqual(["one-offs/OX-S2"]);
    r.s.tickets.push(tk({ id: "OX-S2", title: "Card notes reader, same note (request vn_0b0b0b03)", state: "active", status: "active", his_words: ["vn_0b0b0b03"] }));
    // the R12 row is done: its ticket closes once the stray member is gone
    r.s.tickets[0] = tk({ title: "One measured fact per step (request vn_0b0b0b03)", req: "R12", state: "done", status: "done (approved 2026-12-14)", his_words: ["vn_0b0b0b03"] });
    r.at(2);
    const rep = await r.watch.tick();
    expect(rep.swept?.split).toBe(1);
    expect(r.queue.get(K)!.also).toEqual([]);
    expect(r.queue.get(K)!.comments.some((c) => /Split off OX-S2: it names no requirement, this ticket is R12/.test(c.text))).toBe(true);
    // the next pass files it on its own ticket, never back into the R12 one
    r.at(3);
    await r.watch.tick();
    expect(r.queue.get(K)).toMatchObject({ state: "closed", also: [] });
    expect(r.queue.get("one-offs/OX-S2")).toMatchObject({ id: "one-offs/OX-S2" });
  });

  it("a row split off a still open requirement's ticket does not fold straight back on its topic", () => {
    const r = rig(T0, () => "req:R12");
    r.queue.file({ repo: "one-offs", code: "OX-S1", title: "One measured fact per step", urgent: false });
    r.queue.file({ repo: "one-offs", code: "OX-S2", title: "Card notes reader", urgent: false });
    expect(r.queue.get(K)!.also).toEqual(["one-offs/OX-S2"]);
    expect(r.queue.split(K, "one-offs/OX-S2", "it names no requirement, this ticket is R12")).toBe(true);
    const back = r.queue.file({ repo: "one-offs", code: "OX-S2", title: "Card notes reader", urgent: false });
    expect(back).toMatchObject({ id: "one-offs/OX-S2", topic: "" });
    expect(r.queue.get(K)!.also).toEqual([]);
  });
});
