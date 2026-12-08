import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { createTicketQueue } from "../src/tickets/ticketQueue.js";
import { firstReviewStayFromLog, RECORD_MIN_STAY_MS } from "../src/review/inboxSince.js";

/**
 * the queue was switched on at 21:01Z on 7 Dec. It stamped every card already in his inbox with that minute and
 * gave a ticket already closed no card minute, so "Urgent tickets show in my inbox done within 30 min" read 2 of 24. A card
 * that reached him before the queue first looked now keeps its minute from the spine record; one the queue watched arrive
 * keeps the minute it saw.
 */
const T0 = Date.parse("2026-12-07T21:01:37Z");
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString();
function q0() {
  const db = openDb(":memory:");
  let now = T0;
  const q = createTicketQueue(db, { now: () => new Date(now) });
  return { q, at: (min: number) => (now = T0 + min * 60_000) };
}

describe("a card's minute from the record", () => {
  it("an imported ticket already in his inbox takes the record's earlier minute", () => {
    const { q, at } = q0();
    const k = q.file({ repo: "acme", code: "E907-S21", title: "URGENT: x", urgent: true, imported: true, filedAt: iso(-96) }).id;
    expect(q.observe(k, { state: "in_inbox", why: "imported", imported: true })!.inboxAt).toBe(iso(0));
    expect(q.needsRecord(k)).toBe(true);
    at(1);
    expect(q.observe(k, { state: "in_inbox", cardAt: iso(-54) })!.inboxAt).toBe(iso(-54));
    expect(q.needsRecord(k)).toBe(false);
    expect(q.summary(new Date(T0 + 60_000)).late).toBe(1); // 42 min after filing: late, and named so
  });

  it("an imported ticket already closed gets its card minute; in time counts in time", () => {
    const { q, at } = q0();
    const k = q.file({ repo: "acme", code: "E907-S22", title: "URGENT: y", urgent: true, imported: true, filedAt: iso(-232) }).id;
    q.observe(k, { state: "closed", why: "imported", imported: true });
    at(1);
    expect(q.observe(k, { state: "closed", cardAt: iso(-222) })!.inboxAt).toBe(iso(-222));
    expect(q.summary(new Date(T0 + 60_000)).late).toBe(0);
  });

  it("a minute after the first look, before filing, or for a watched card is refused", () => {
    const { q, at } = q0();
    const k = q.file({ repo: "acme", code: "E907-S23", title: "URGENT: z", urgent: true, imported: true, filedAt: iso(-87) }).id;
    q.observe(k, { state: "closed", why: "imported", imported: true });
    at(1);
    expect(q.observe(k, { state: "closed", cardAt: iso(13) })!.inboxAt).toBeUndefined(); // came after the first look
    expect(q.observe(k, { state: "closed", cardAt: iso(-200) })!.inboxAt).toBeUndefined(); // before it was filed
    const w = q.file({ repo: "acme", code: "E907-S24", title: "URGENT: w", urgent: true, imported: true }).id;
    q.observe(w, { state: "working", why: "imported", imported: true });
    at(50);
    q.observe(w, { state: "in_inbox" });
    expect(q.needsRecord(w)).toBe(false);
    expect(q.observe(w, { state: "in_inbox", cardAt: iso(-5) })!.inboxAt).toBe(iso(50));
  });
});

describe("the first stay in review from the spine log", () => {
  const c = (min: number) => `C ${Math.round((T0 + min * 60_000) / 1000)}`;
  const row = (s: string) => `+| E907-S23 | Ticket worker | run_x | URGENT: two key results | ${s} | none |`;
  it("skips a stay closed a minute later and takes the next real one", () => {
    const log = [c(-87), row("ready"), c(-86), row("active"), c(-63), row("review"), c(-62), row("done (no confirm: x)"), c(13), row("review"), c(118), row("done")].join("\n");
    expect(firstReviewStayFromLog(log, "E907-S23", 4)).toBe(iso(13));
  });
  it("a stay still open counts; none at all is undefined", () => {
    expect(firstReviewStayFromLog([c(-30), row("ready"), c(-10), row("review")].join("\n"), "E907-S23", 4)).toBe(iso(-10));
    expect(firstReviewStayFromLog([c(-30), row("ready"), c(-10), row("done")].join("\n"), "E907-S23", 4)).toBeUndefined();
    expect(RECORD_MIN_STAY_MS).toBe(5 * 60_000);
  });
});
