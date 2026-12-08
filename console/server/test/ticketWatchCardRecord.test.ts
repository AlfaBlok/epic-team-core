import { describe, expect, it } from "vitest";
import { openDb, type DB } from "../src/db.js";
import type { Ticket } from "../src/tickets/ticketIndex.js";
import { createTicketQueue } from "../src/tickets/ticketQueue.js";
import { createTicketWatch, type CardSeen } from "../src/tickets/ticketWatch.js";

/**
 * His vn_a58b7ba9 (7 Dec: "Every minute seems super heavy"): since the card-time count, a pass awaited a git look-up per
 * ticket (the card's minute from the spine record), so after each restart passes took 30 to 190 s and overlapped. The
 * look-up now runs behind the passes, one ticket at a time, its answers kept in the database across restarts, and a
 * tick that comes while a pass runs joins it.
 */
const T0 = Date.parse("2026-12-07T20:00:00Z");
const K = "one-offs/OX-S1";
const tk = (): Ticket => ({
  repo: "one-offs",
  id: "OX-S1",
  world: null,
  epic: null,
  spine: "docs/spines/root.md",
  title: "URGENT: three light laptops (request vn_28d7b08a)",
  state: "review",
  status: "review",
  owner: "Ticket worker",
  dispatched: 0,
  lease_until: null,
  kr: [],
  his_words: [],
  made: "2026-12-07T19:00Z",
  last_moved: "2026-12-07T19:00Z",
  link: null,
  next: null,
  why: null,
});

function rig(db: DB, s: { now: number; asked: number; answer: () => Promise<string | undefined>; cardsCalls: number; cardsGate?: Promise<void> }) {
  const clock = () => new Date(s.now);
  const queue = createTicketQueue(db, { now: clock });
  const cards = new Map<string, CardSeen>([[K, { id: "c1", inInbox: true }]]);
  const watch = createTicketWatch({
    queue,
    tickets: () => [tk()],
    cards: async () => {
      s.cardsCalls++;
      if (s.cardsGate) await s.cardsGate;
      return cards;
    },
    runOf: () => undefined,
    queueRow: async () => undefined,
    refresh: async () => undefined,
    wake: async () => undefined,
    now: clock,
    quiet: { indexVersion: () => "v1", runsMark: () => "r1", clocks: () => ({ timers: 0, urgent: 0 }) },
    cardAtOf: () => {
      s.asked++;
      return s.answer();
    },
  });
  return { queue, watch };
}

describe("the card-time look-up runs behind the passes", () => {
  it("a pass never waits on it; the answer is used by the next pass and kept across a restart", async () => {
    const db = openDb(":memory:");
    let release!: (v: string) => void;
    const s = { now: T0, asked: 0, cardsCalls: 0, answer: () => new Promise<string | undefined>((r) => (release = r)) };
    const a = rig(db, s);
    const first = await a.watch.tick(); // returns although the look-up has not answered
    expect(first.recordWaiting).toBe(1);
    expect(a.queue.get(K)!.inboxAt).toBe(new Date(T0).toISOString()); // stamped by the first look for now
    release("2026-12-07T19:30:00Z");
    await a.watch.settled();
    expect(a.watch.cost().recordLookups).toMatchObject({ done: 1, waiting: 0 });
    s.now = T0 + 60_000;
    expect((await a.watch.tick()).why).toBe("a card time was found in the record");
    expect(a.queue.get(K)!.inboxAt).toBe("2026-12-07T19:30:00.000Z"); // the same minute as before
    // a restart: a new watcher on the same database asks git nothing it already knows
    const b = rig(db, s);
    s.now = T0 + 2 * 60_000;
    await b.watch.tick();
    await b.watch.settled();
    expect(s.asked).toBe(1);
    expect(b.watch.cost().recordLookups.done).toBe(0);
  });

  it("'no card time' is kept too: asked again only after 30 minutes, restart or not", async () => {
    const db = openDb(":memory:");
    const s = { now: T0, asked: 0, cardsCalls: 0, answer: async () => undefined };
    const a = rig(db, s);
    await a.watch.tick();
    await a.watch.settled();
    expect(s.asked).toBe(1);
    s.now = T0 + 10 * 60_000;
    const b = rig(db, s); // restart
    await b.watch.tick();
    await b.watch.settled();
    expect(s.asked).toBe(1);
    s.now = T0 + 31 * 60_000;
    await b.watch.tick();
    await b.watch.settled();
    expect(s.asked).toBe(2);
  });

  it("passes never overlap: a tick that comes while a pass runs joins it", async () => {
    const db = openDb(":memory:");
    let open!: () => void;
    const s = { now: T0, asked: 0, cardsCalls: 0, answer: async () => undefined, cardsGate: new Promise<void>((r) => (open = r)) };
    const a = rig(db, s);
    const p1 = a.watch.tick();
    const p2 = a.watch.tick();
    open();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toBe(r2);
    expect(s.cardsCalls).toBe(1);
    expect(a.watch.cost()).toMatchObject({ ticks: 1, overlapped: 1 });
  });
});
