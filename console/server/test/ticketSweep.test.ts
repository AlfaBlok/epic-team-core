import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import type { Ticket } from "../src/tickets/ticketIndex.js";
import { createTicketQueue, type QueueTicket } from "../src/tickets/ticketQueue.js";
import { createTicketWatch, heldCards, type CardSeen } from "../src/tickets/ticketWatch.js";

/**
 * The blueprint's build step 2 (docs/blueprint/README.md, "From your words to a card" and "How we know it
 * holds"): the sweeper widened to every card waiting on him and every request of his. Each test is the probe of one
 * replay case in docs/blueprint/replay/cases.json (F01, F02, F13, F15, F30, F65): written red first, then the build.
 */
const T0 = Date.parse("2026-12-10T08:00:00Z");
const tk = (p: Partial<Ticket> = {}): Ticket => ({
  repo: "one-offs",
  id: "OX-S1",
  world: null,
  epic: null,
  spine: "docs/spines/root.md",
  title: "Three light laptops (request vn_28d7b08a)",
  state: "ready",
  status: "ready",
  owner: "Ticket worker",
  dispatched: 0,
  lease_until: null,
  kr: [],
  his_words: ["Find me three light laptops (vn_28d7b08a)"],
  made: "2026-12-10T08:00Z",
  last_moved: "2026-12-10T08:00Z",
  link: null,
  next: null,
  why: null,
  ...p,
});

function rig(o: { reopenOk?: boolean } = {}) {
  const db = openDb(":memory:");
  let now = T0;
  const clock = () => new Date(now);
  const queue = createTicketQueue(db, { now: clock });
  const s = {
    tickets: [tk()] as Ticket[],
    cards: new Map<string, CardSeen>(),
    run: undefined as { id: string; alive: boolean; started?: string } | undefined,
    queued: [] as { id: string; words: string }[],
    refreshed: [] as string[],
    reopened: [] as { id: string; why: string }[],
    woke: [] as { id: string; text: string; key: string }[],
  };
  const watch = createTicketWatch({
    queue,
    tickets: () => s.tickets,
    cards: async () => s.cards,
    runOf: () => s.run,
    queueRow: async (t: QueueTicket) => void s.queued.push({ id: t.id, words: t.hisWords }),
    refresh: async (t: QueueTicket) => void s.refreshed.push(t.id),
    wake: async (t: QueueTicket, text: string, key: string) => void s.woke.push({ id: t.id, text, key }),
    reopen: async (t: QueueTicket, why: string) => {
      s.reopened.push({ id: t.id, why });
      return o.reopenOk ?? true;
    },
    now: clock,
  });
  const tick = watch.tick;
  watch.tick = async () => {
    const rep = await tick();
    await watch.settled();
    return rep;
  };
  return { queue, watch, s, at: (min: number) => (now = T0 + min * 60_000), iso: (min: number) => new Date(T0 + min * 60_000).toISOString() };
}
const K = "one-offs/OX-S1";
const inInbox = (): CardSeen => ({ id: "card-1", inInbox: true });

describe("the sweeper widened to every card and every request (blueprint step 2)", () => {
  it("F01: a card gone from his inbox without his press comes back: its checkout refreshed at once, then its manager woken", async () => {
    const r = rig();
    r.s.tickets = [tk({ state: "review", status: "review" })];
    r.s.cards.set(K, inInbox());
    await r.watch.tick();
    expect(r.queue.get(K)!.state).toBe("in_inbox");
    // the card leaves his inbox; the row still says review: no press of his moved it
    r.at(10);
    r.s.cards.clear();
    const rep = await r.watch.tick();
    expect(rep.swept?.cardsLeft).toBe(1);
    expect(r.s.refreshed).toEqual([K]); // at once, never after a 30-minute deadline
    expect(r.queue.get(K)!.comments.some((c) => /left his inbox without his press/.test(c.text))).toBe(true);
    expect(r.s.woke).toEqual([]);
    // still gone two minutes later: its manager is woken to bring it back (once)
    r.at(13);
    await r.watch.tick();
    expect(r.s.woke).toHaveLength(1);
    expect(r.s.woke[0].text).toMatch(/left his inbox without his press/);
    r.at(20);
    await r.watch.tick();
    expect(r.s.woke).toHaveLength(1);
  });

  it("F02: a request of his that lands on a closed row reopens it (never sits on the closed row)", async () => {
    const r = rig();
    r.s.tickets = [tk({ state: "done", status: "done (no confirm: answered in chat)" })];
    await r.watch.tick();
    expect(r.queue.get(K)!.state).toBe("closed");
    // a day later a new request of his lands on the closed row
    r.at(24 * 60);
    r.s.tickets = [tk({ state: "done", status: "done (no confirm: answered in chat)", his_words: ["Find me three light laptops (vn_28d7b08a)", "And a bag for them (vn_ab12cd34)"] })];
    const rep = await r.watch.tick();
    expect(rep.swept?.reopened).toBe(1);
    expect(r.s.reopened).toHaveLength(1);
    expect(r.s.reopened[0]).toMatchObject({ id: K });
    expect(r.s.reopened[0].why).toMatch(/vn_ab12cd34/);
    // reopened once, never twice for the same request
    r.at(24 * 60 + 5);
    await r.watch.tick();
    expect(r.s.reopened).toHaveLength(1);
  });

  it("F13: a card the card check holds gets an owner and a due time, and is chased past it", async () => {
    const r = rig();
    r.s.tickets = [tk({ state: "review", status: "review", owner: "run_ab12cd34 — review" })];
    r.s.cards.set(K, { id: "card-1", inInbox: false, held: "its link opens on words" });
    await r.watch.tick();
    const t = r.queue.get(K)!;
    expect(t.state).toBe("answer_ready");
    expect(t.owner).toMatch(/run_ab12cd34/);
    expect(t.deadlineAt).toBeTruthy();
    expect(t.comments.some((c) => /held by the card check: its link opens on words/.test(c.text) && /due/.test(c.text))).toBe(true);
    // past its due time: its worker is started again to fix the card (a refresh cannot fix a held card)
    r.at(31);
    await r.watch.tick();
    expect(r.s.queued.map((x) => x.id)).toEqual([K]);
    expect(r.s.refreshed).toEqual([]);
  });

  it("held cards are read from the rows waiting on him, its evidence link checked or not yet (pending_live)", () => {
    const v = (kind: string, reason?: string) => ({ kind, ...(reason ? { reason } : {}) });
    const m = heldCards([
      { id: "c1", ref: "OX-S1", repo: "one-offs", state: "pending_live", verdict: v("fails-qc", "evidence opens on text") },
      { id: "c2", ref: "OX-S2", repo: "one-offs", state: "review", verdict: v("needs-rewriting") },
      { id: "c3", ref: "OX-S3", repo: "one-offs", state: "review", verdict: v("card") },
      { id: "c4", ref: "OX-S4", repo: "one-offs", state: "approved", verdict: v("fails-qc") },
    ]);
    expect([...m.keys()]).toEqual(["one-offs/OX-S1", "one-offs/OX-S2"]);
    expect(m.get("one-offs/OX-S1")).toEqual({ id: "c1", inInbox: false, held: "evidence opens on text" });
    expect(m.get("one-offs/OX-S2")!.held).toBe("needs-rewriting");
  });

  it("F15: a late start on an urgent request is caught: no worker by its due time wakes its manager, once a round", async () => {
    const r = rig();
    r.s.tickets = [tk({ title: "URGENT: three light laptops (request vn_28d7b08a)" })];
    await r.watch.tick();
    expect(r.queue.get(K)!.urgency).toBe("urgent");
    r.at(21);
    const rep = await r.watch.tick();
    expect(rep.swept?.lateStarts).toBe(1);
    const late = r.s.woke.filter((w) => /late start/.test(w.text));
    expect(late).toHaveLength(1);
    expect(late[0].text).toMatch(/no worker started/);
    r.at(40);
    await r.watch.tick();
    expect(r.s.woke.filter((w) => /late start/.test(w.text))).toHaveLength(1);
  });

  it("F30: a request whose hand-off is closed (its card reached him) never restarts a round: a retry is never briefed with it", async () => {
    const r = rig();
    r.s.tickets = [tk({ state: "review", status: "review", his_words: ["Can you clarify the inbox for each ruling? (vn_14490000)"] })];
    r.s.cards.set(K, inInbox());
    await r.watch.tick();
    expect(r.queue.get(K)!.state).toBe("in_inbox");
    // the team takes the row back into work; no new word of his
    r.at(30);
    r.s.cards.clear();
    r.s.tickets = [tk({ state: "active", status: "active (iteration 2)", his_words: ["Can you clarify the inbox for each ruling? (vn_14490000)"] })];
    await r.watch.tick();
    expect(r.queue.get(K)!.state).toBe("working");
    // its working deadline passes with no run: the retry carries no word of his already answered
    r.at(30 + 201);
    await r.watch.tick();
    expect(r.s.queued).toHaveLength(1);
    expect(r.s.queued[0].words).toBe("");
    // a new word of his after the card reached him is an open request: the next retry is briefed with it
    r.queue.comment(K, { by: "Sam", text: "Also say what happens to the asks", at: r.iso(30 + 202) });
    r.at(30 + 202 + 201);
    await r.watch.tick();
    expect(r.s.queued).toHaveLength(2);
    expect(r.s.queued[1].words).toBe("Also say what happens to the asks");
  });

  it("F65: a request that never reports back is chased: its row closed with no card and no press of his", async () => {
    const r = rig();
    await r.watch.tick();
    // the team closes the row; no card ever reached his inbox
    r.at(30);
    r.s.tickets = [tk({ state: "done", status: "done (no confirm: covered elsewhere)", last_moved: "2026-12-10T08:30Z" })];
    const rep = await r.watch.tick();
    expect(rep.swept?.unreported).toBe(1);
    expect(r.s.woke).toHaveLength(1);
    expect(r.s.woke[0].text).toMatch(/never reported back/);
    r.at(60);
    await r.watch.tick();
    expect(r.s.woke).toHaveLength(1);
    // a row closed by his own press, or folded into another row, is never chased
    const p = rig();
    p.s.tickets = [tk({ state: "review", status: "review" }), tk({ id: "OX-S2", title: "Phone (vn_aa11bb22)", his_words: ["phone (vn_aa11bb22)"] })];
    p.s.cards.set(K, inInbox());
    await p.watch.tick();
    p.at(30);
    p.s.cards.clear();
    p.s.tickets = [tk({ state: "done", status: "done (approved by Sam 2026-12-10)" }), tk({ id: "OX-S2", title: "Phone (vn_aa11bb22)", his_words: ["phone (vn_aa11bb22)"], state: "done", status: "done (folded into OX-S7)" })];
    expect((await p.watch.tick()).swept?.unreported ?? 0).toBe(0);
    expect(p.s.woke).toEqual([]);
  });
});
