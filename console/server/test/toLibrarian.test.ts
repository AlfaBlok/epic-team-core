import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { cardNotePoint, deskPoint, type TicketLookup } from "../src/desk/toLibrarian.js";
import { createLibrarian } from "../src/tickets/librarian.js";
import { createTicketQueue, ticketKey } from "../src/tickets/ticketQueue.js";

/**
 * His yes on the blueprint status card, 14 Dec: "Yes: reopen the Librarian until every request goes through it". Every
 * request the desk placed, and every note he leaves on a card, reaches the Librarian in code and gets one ruling.
 */
const T0 = Date.parse("2026-12-14T12:00:00Z");

function rig() {
  const db = openDb(":memory:");
  let now = T0;
  const clock = () => new Date(now);
  const queue = createTicketQueue(db, { now: clock });
  const lib = createLibrarian(db, queue, { now: clock });
  const ticketOf: TicketLookup = (repo, code) => queue.get(ticketKey(repo, code));
  return { db, queue, lib, ticketOf, tick: (min: number) => (now += min * 60_000) };
}

describe("every request goes through the Librarian", () => {
  it("a request the desk filed a new row for is ruled a new subject on that row", () => {
    const { lib, queue, ticketOf } = rig();
    const req = { request: "ch_1a2b3c4d", at: "2026-12-14T11:58:00Z", words: "Find me a dentist in Valencia" };
    const p = deskPoint(req, [{ repo: "jobs", code: "E907-S9", path: "docs/spines/root.md", status: "ready", title: "One-off: dentist in Valencia" }], ticketOf)!;
    const r = lib.rule(p);
    expect(r.kind).toBe("new");
    expect(r.target).toBe("jobs/E907-S9");
    expect(queue.get("jobs/E907-S9")?.requestIds).toContain("ch_1a2b3c4d");
    expect(lib.rulings().length).toBe(1);
  });

  it("a request the desk put on a ticket open before his words joins it, never a second ticket", () => {
    const { lib, queue, ticketOf, tick } = rig();
    queue.file({ repo: "home_repo", code: "E907-S3", title: "the desk hands every request to the Librarian", urgent: false });
    tick(10);
    const at = new Date(T0 + 9 * 60_000).toISOString();
    const p = deskPoint({ request: "vn_5e6f7a8b", at, words: "and the card notes too" }, [{ repo: "home_repo", code: "E907-S3", path: "docs/spines/x.md", status: "working" }], ticketOf)!;
    expect(p.reading?.kind).toBe("joins");
    const r = lib.rule(p);
    expect(r.kind).toBe("joins");
    expect(r.target).toBe("home_repo/E907-S3");
    expect(queue.list({ open: true }).length).toBe(1);
  });

  it("a request on no open row is not handed over yet, and one handed twice keeps its one ruling", () => {
    const { lib, ticketOf } = rig();
    const req = { request: "ch_99aa88bb", at: "2026-12-14T11:50:00Z", words: "status?" };
    expect(deskPoint(req, [{ repo: "home_repo", code: "E907-S5", path: "x.md", status: "review" }], ticketOf)).toBeUndefined();
    const p = deskPoint(req, [{ repo: "home_repo", code: "E907-S6", path: "x.md", status: "ready" }], ticketOf)!;
    const a = lib.rule(p);
    const b = lib.rule(p);
    expect(b.id).toBe(a.id);
    expect(lib.rulings().length).toBe(1);
  });

  it("a note on an open card joins that card's ticket", () => {
    const { lib, queue, ticketOf } = rig();
    queue.file({ repo: "home_repo", code: "E907-S2", title: "where each blueprint step stands", urgent: false });
    const r = lib.rule(cardNotePoint({ repo: "home_repo", ref: "E907-S2", path: "docs/spines/x.md", words: "show the Librarian too", at: "2026-12-14T12:00:00Z", key: "abc123" }, ticketOf));
    expect(r.request).toBe("note:home_repo/E907-S2@abc123");
    expect(r.kind).toBe("joins");
    expect(r.target).toBe("home_repo/E907-S2");
  });
});
