import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { createLibrarian, oneOffObjective, reqOf } from "../src/tickets/librarian.js";
import { createTicketQueue } from "../src/tickets/ticketQueue.js";

/**
 * The blueprint's build step 5 (docs/blueprint/README.md, "A request's path, and the Librarian"): the Librarian at intake,
 * one ticket per subject. Every request, his or the team's, gets one ruling per point (joins, supersedes, new subject,
 * clarify) before any ticket exists; code holds what a ruling may never break. Each test is the probe of one replay case
 * (docs/blueprint/replay/cases.json), written red first, then the build.
 */
const T0 = Date.parse("2026-12-12T17:00:00Z");

function rig() {
  const db = openDb(":memory:");
  let now = T0;
  const clock = () => new Date(now);
  const queue = createTicketQueue(db, { now: clock });
  const lib = createLibrarian(db, queue, { now: clock });
  return { db, queue, lib, tick: (min: number) => (now += min * 60_000) };
}

describe("the Librarian at intake (blueprint step 5)", () => {
  it("F04: a failed transcription is recorded and reaches him as one question; no ticket or draft starts without it", () => {
    const { lib, queue } = rig();
    const r = lib.rule({ request: "vn_0a0a0a01", words: "", at: "2026-12-12T16:00:00Z", by: "him", repo: "one-offs", code: "OX-S1", title: "WhatsApp note", transcript: "failed" });
    expect(r.kind).toBe("clarify");
    expect(r.question).toMatch(/could not be transcribed/);
    expect(queue.get("one-offs/OX-S1")).toBeUndefined();
    expect(lib.failures().map((f) => f.request)).toEqual(["vn_0a0a0a01"]);
  });

  it("F06: a one-off gets its objective, and the request is on a ticket the sweeper watches", () => {
    const { lib, queue } = rig();
    const r = lib.rule({ request: "vn_0b0b0b01", words: "The charger for the Tesla keeps failing, find a new one", at: "2026-12-12T16:50:00Z", by: "him", repo: "one-offs", code: "OX-S2", title: "A new Tesla charger" });
    expect(r.kind).toBe("new");
    expect(r.objectives[0]).toMatch(/^one-off: /);
    expect(queue.get("one-offs/OX-S2")?.requestIds).toContain("vn_0b0b0b01");
    expect(lib.objectivesOf("one-offs/OX-S2")).toEqual(r.objectives);
  });

  it("F16: the desk marks urgent and the ticket carries it", () => {
    const { lib, queue } = rig();
    lib.rule({ request: "vn_0c0c0c01", words: "I need the house contract read today", at: "2026-12-12T16:59:00Z", by: "him", repo: "one-offs", code: "OX-S3", title: "Read the house contract", urgent: true, objectives: ["where-to-live"] });
    expect(queue.get("one-offs/OX-S3")?.urgency).toBe("urgent");
  });

  it("F20: a join keeps the higher urgency", () => {
    const { lib, queue } = rig();
    lib.rule({ request: "vn_0d0d0d01", words: "Find a phone case for the Pixel 10", at: "2026-12-12T15:00:00Z", by: "him", repo: "one-offs", code: "OX-S4", title: "A Pixel 10 phone case", objectives: ["phone"] });
    const r = lib.rule({ request: "vn_0d0d0d02", words: "Pixel 10 case, urgent now", at: "2026-12-12T16:59:00Z", by: "him", repo: "one-offs", code: "OX-S5", title: "Pixel 10 phone case", urgent: true, objectives: ["phone"], reading: { kind: "joins", target: "one-offs/OX-S4", why: "same case" } });
    expect(r.kind).toBe("joins");
    expect(queue.get("one-offs/OX-S4")?.urgency).toBe("urgent");
  });

  it("F21: a join keeps every result's evidence on the one card", () => {
    const { lib } = rig();
    lib.rule({ request: "vn_0e0e0e01", words: "House in Teruel, check the roof", at: "2026-12-12T15:00:00Z", by: "him", repo: "one-offs", code: "OX-S6", title: "Teruel house roof", objectives: ["where-to-live"], evidence: ["http://host1.example.com:19401/?focus=roof"] });
    lib.rule({ request: "vn_0e0e0e02", words: "and the Teruel house heating", at: "2026-12-12T16:00:00Z", by: "him", repo: "one-offs", code: "OX-S7", title: "Teruel house heating", objectives: ["where-to-live"], evidence: ["http://host1.example.com:19402/?focus=heat"], reading: { kind: "joins", target: "one-offs/OX-S6", why: "the same house" } });
    expect(lib.evidenceOf("one-offs/OX-S6")).toEqual(["http://host1.example.com:19401/?focus=roof", "http://host1.example.com:19402/?focus=heat"]);
  });

  it("F22: one ruling at a time per objective: a second question on the same subject joins the open one", () => {
    const { lib } = rig();
    const a = lib.rule({ request: "row:EX-S1", words: "Should the house budget include furniture?", at: "2026-12-12T16:59:00Z", by: "team", repo: "one-offs", code: "OX-S8", title: "House budget furniture", objectives: ["where-to-live"], reading: { kind: "clarify", why: "his budget note is silent on it", question: "Does the house budget include furniture?" } });
    const b = lib.rule({ request: "row:EX-S2", words: "House budget: furniture in or out?", at: "2026-12-12T16:59:30Z", by: "team", repo: "one-offs", code: "OX-S9", title: "House budget furniture", objectives: ["where-to-live"], reading: { kind: "clarify", why: "same", question: "Is furniture in the house budget?" } });
    expect(a.kind).toBe("clarify");
    expect(b.id).toBe(a.id);
    expect(lib.openQuestions("where-to-live")).toHaveLength(1);
  });

  it("F23: a note on a card he answered is a new subject, never a hidden join", () => {
    const { lib, queue } = rig();
    lib.rule({ request: "vn_0f0f0f01", words: "Compare two laptops", at: "2026-12-12T12:00:00Z", by: "him", repo: "one-offs", code: "OX-S10", title: "Compare two laptops", objectives: ["laptop"] });
    queue.observe("one-offs/OX-S10", { state: "closed", why: "his press" });
    const r = lib.rule({ request: "vn_0f0f0f02", words: "Now find me a dock for it", at: "2026-12-12T16:00:00Z", by: "him", repo: "one-offs", code: "OX-S11", title: "A dock for the laptop", objectives: ["laptop"], onCard: "one-offs/OX-S10" });
    expect(r.kind).toBe("new");
    expect(r.target).toBe("one-offs/OX-S11");
    expect(queue.get("one-offs/OX-S11")?.state).toBe("received");
  });

  it("F25: one request lands on one ticket only", () => {
    const { lib, queue } = rig();
    const a = lib.rule({ request: "vn_1a1a1a01", words: "The Teruel note: visit on Friday", at: "2026-12-12T16:00:00Z", by: "him", repo: "one-offs", code: "OX-S12", title: "Teruel visit Friday", objectives: ["where-to-live"] });
    const b = lib.rule({ request: "vn_1a1a1a01", words: "The Teruel note: visit on Friday", at: "2026-12-12T16:00:00Z", by: "team", repo: "one-offs", code: "OX-S13", title: "House tour in Teruel", objectives: ["where-to-live"] });
    expect(b.target).toBe(a.target);
    expect(queue.get("one-offs/OX-S13")).toBeUndefined();
  });

  it("F26: tickets the team makes pass the Librarian too: one page, one card", () => {
    const { lib, queue } = rig();
    lib.rule({ request: "row:EX-S20", words: "Preview of the sidebar, his yes", at: "2026-12-12T16:00:00Z", by: "team", repo: "home", code: "EX-S20", title: "Sidebar preview for his yes", link: "http://host1.example.com:19470/?focus=sidebar" });
    const r = lib.rule({ request: "row:EX-S21", words: "Sidebar preview, ask his yes", at: "2026-12-12T16:30:00Z", by: "team", repo: "home", code: "EX-S21", title: "Ask his yes on the sidebar preview", link: "http://host1.example.com:19470/" });
    expect(r.kind).toBe("joins");
    expect(r.target).toBe("home/EX-S20");
    expect(queue.get("home/EX-S21")?.id).toBe("home/EX-S20");
  });

  it("F50: every join renames the ticket's round from his newest words", () => {
    const { lib, queue, db } = rig();
    lib.rule({ request: "vn_1b1b1b01", words: "beachhead market for the product", at: "2026-12-01T10:00:00Z", by: "him", repo: "home", code: "EX-S30", title: "The beachhead market Core: reuses desk Req: R0" });
    lib.rule({ request: "vn_1b1b1b02", words: "agent context must be built by code from three layers", at: "2026-12-12T16:00:00Z", by: "him", repo: "home", code: "EX-S31", title: "Agent context by code Core: changes kernel Req: R0" });
    const row = db.prepare("SELECT round_words, round_title, round_name FROM ticket_queue WHERE key = ?").get("home/EX-S30") as { round_words: string; round_title: string; round_name: string | null };
    expect(row.round_words).toBe("agent context must be built by code from three layers");
    expect(row.round_title).toBe(queue.get("home/EX-S30")?.title);
    expect(row.round_name).toBeNull();
  });

  it("F52: each request carries its date: an old note enters as old", () => {
    const { lib, queue } = rig();
    const r = lib.rule({ request: "vn_1c1c1c01", words: "Add the Valencia flat to the list", at: "2026-11-17T09:00:00Z", by: "him", repo: "one-offs", code: "OX-S14", title: "Valencia flat for the list", objectives: ["where-to-live"] });
    expect(r.old).toBe(true);
    const t = queue.get("one-offs/OX-S14")!;
    expect(t.filedAt).toBe("2026-11-17T09:00:00.000Z");
    expect(t.comments.some((c) => /old note of 17 Nov/.test(c.text))).toBe(true);
  });

  it("F60: a one-off gets its objective, so one hunt is one ticket", () => {
    const { lib, queue } = rig();
    lib.rule({ request: "vn_1d1d1d01", words: "Find me a new phone, OnePlus 15 or POCO X8", at: "2026-12-12T10:00:00Z", by: "him", repo: "one-offs", code: "OX-S15", title: "New phone: OnePlus 15 or POCO X8" });
    const r = lib.rule({ request: "vn_1d1d1d02", words: "What about the POCO X8 Pro price at Unieuro, against the OnePlus 15?", at: "2026-12-12T12:00:00Z", by: "him", repo: "one-offs", code: "OX-S16", title: "POCO X8 Pro at Unieuro against OnePlus 15" });
    expect(r.kind).toBe("joins");
    expect(r.target).toBe("one-offs/OX-S15");
    expect(queue.get("one-offs/OX-S16")?.id).toBe("one-offs/OX-S15");
    expect(r.objectives).toEqual(lib.objectivesOf("one-offs/OX-S15"));
  });

  it("F61: one open ticket per subject: every way in passes the Librarian, a row the desk writes too", () => {
    const db = openDb(":memory:");
    let now = T0;
    const clock = () => new Date(now);
    const lib = createLibrarian(db, undefined, { now: clock });
    const queue = createTicketQueue(db, { now: clock, topicOf: lib.topicOf });
    lib.attach(queue);
    queue.file({ repo: "home", code: "EX-S40", title: "Agent context built from three layers Core: changes kernel Req: R0", urgent: false });
    now += 60 * 60_000;
    const b = queue.file({ repo: "home", code: "EX-S41", title: "Context for each agent by code Core: changes kernel Req: R0", urgent: false });
    expect(b.id).toBe("home/EX-S40");
    expect(b.mergedFrom).toBe("home/EX-S41");
  });

  it("F63: one open ticket per requirement", () => {
    const { lib, queue } = rig();
    lib.rule({ request: "row:EX-S50", words: "R12 check", at: "2026-12-12T15:00:00Z", by: "team", repo: "home", code: "EX-S50", title: "Check against his words Core: changes inbox Req: R12" });
    const b = lib.rule({ request: "row:EX-S51", words: "R12 again", at: "2026-12-12T15:30:00Z", by: "team", repo: "home", code: "EX-S51", title: "Fact check before done Core: changes inbox Req: R12" });
    const c = lib.rule({ request: "row:EX-S52", words: "R12 third", at: "2026-12-12T16:00:00Z", by: "team", repo: "home", code: "EX-S52", title: "Card QC Core: changes inbox Req: R12" });
    expect([b.target, c.target]).toEqual(["home/EX-S50", "home/EX-S50"]);
    expect(queue.list().filter((t) => t.state !== "closed")).toHaveLength(1);
  });

  it("F64: one open ticket per subject, under every objective it names", () => {
    const { lib } = rig();
    lib.rule({ request: "vn_1e1e1e01", words: "data graphs for every objective", at: "2026-12-12T10:00:00Z", by: "him", repo: "home", code: "EX-S60", title: "Data graphs", objectives: ["kernel-keep-clear-priorities"] });
    lib.rule({ request: "vn_1e1e1e02", words: "the data graphs again, for social too", at: "2026-12-12T12:00:00Z", by: "him", repo: "home", code: "EX-S61", title: "Data graphs for social", objectives: ["social-growth"], reading: { kind: "joins", target: "home/EX-S60", why: "the same graphs" } });
    expect(lib.objectivesOf("home/EX-S60")).toEqual(["kernel-keep-clear-priorities", "social-growth"]);
  });

  it("F66: one request lands on one ticket only, even asked through a second way in", () => {
    const { lib } = rig();
    const a = lib.rule({ request: "vn_1f1f1f01", words: "coaches.net car count", at: "2026-12-12T10:00:00Z", by: "him", repo: "one-offs", code: "OX-S17", title: "Car count on coaches.net", objectives: ["cars"] });
    const b = lib.rule({ request: "vn_1f1f1f01", words: "how many cars on coaches.net", at: "2026-12-12T10:00:00Z", by: "him", repo: "one-offs", code: "OX-S18", title: "Coaches net cars", objectives: ["cars"], reading: { kind: "new", why: "looks new" } });
    expect(b.target).toBe(a.target);
    expect(lib.rulings({ request: "vn_1f1f1f01" })).toHaveLength(1);
  });

  it("F67: tickets the team makes pass the Librarian too: the house decision stays one ticket", () => {
    const { lib, queue } = rig();
    lib.rule({ request: "vn_2a2a2a01", words: "Decide the house: Teruel or Valencia", at: "2026-12-12T10:00:00Z", by: "him", repo: "one-offs", code: "OX-S19", title: "House decision: Teruel or Valencia", objectives: ["where-to-live"] });
    const r = lib.rule({ request: "row:OX-S20", words: "Score Teruel and Valencia for the house decision", at: "2026-12-12T11:00:00Z", by: "team", repo: "one-offs", code: "OX-S20", title: "House decision scoring Teruel Valencia", objectives: ["where-to-live"] });
    expect(r.kind).toBe("joins");
    expect(r.target).toBe("one-offs/OX-S19");
    expect(queue.get("one-offs/OX-S20")?.id).toBe("one-offs/OX-S19");
  });

  it("supersedes: the old ticket stops before work starts, the new one says what it replaced", () => {
    const { lib, queue } = rig();
    lib.rule({ request: "vn_2b2b2b01", words: "Book the flat in Milan", at: "2026-12-12T10:00:00Z", by: "him", repo: "one-offs", code: "OX-S21", title: "Book the Milan flat", objectives: ["where-to-live"] });
    const r = lib.rule({ request: "vn_2b2b2b02", words: "Forget Milan, book Turin instead", at: "2026-12-12T12:00:00Z", by: "him", repo: "one-offs", code: "OX-S22", title: "Book a flat in Turin", objectives: ["where-to-live"], reading: { kind: "supersedes", target: "one-offs/OX-S21", why: "he moved on from Milan" } });
    expect(r.kind).toBe("supersedes");
    expect(queue.get("one-offs/OX-S21")?.state).toBe("closed");
    expect(queue.get("one-offs/OX-S22")?.comments.some((c) => /replaces OX-S21/.test(c.text))).toBe(true);
  });

  it("names the requirement and a one-off objective plainly", () => {
    expect(reqOf("Card QC Core: changes inbox Req: R12")).toBe("R12");
    expect(reqOf("Two parts Req: R8/packager")).toBe("R8");
    expect(reqOf("No requirement")).toBeUndefined();
    expect(oneOffObjective("New phone: OnePlus 15 or POCO X8")).toBe("one-off: new phone oneplus");
  });
});

describe("follow-up rows of one card note stay apart by requirement ", () => {
  // one note on a card dispatched four tickets, each naming its own requirement. The ticket index cut each title at
  // "Core:", the Req went with it, and the request id alone folded all four into the parent: its card, already in the
  // inbox, read "received" again and a worker was started on it for nothing.
  function rig2() {
    const db = openDb(":memory:");
    const clock = () => new Date(T0);
    const lib = createLibrarian(db, undefined, { now: clock });
    const queue = createTicketQueue(db, { now: clock, topicOf: lib.topicOf });
    lib.attach(queue);
    const parent = queue.file({ repo: "home", code: "EX-S90", title: "Audit of the new parts", urgent: false, words: "can we please go forward", requestIds: ["vn_0b0b0b02"] });
    return { queue, parent };
  }
  it("a row whose requirement the watcher hands apart gets its own ticket, not the one holding its request", () => {
    const { queue, parent } = rig2();
    const a = queue.file({ repo: "home", code: "EX-S91", title: "One measured fact per step", req: "R12", urgent: false, words: "vn_0b0b0b02", requestIds: ["vn_0b0b0b02"] });
    expect(a.id).toBe("home/EX-S91");
    expect(a.topic).toBe("req:R12");
    expect(queue.get(parent.id)!.also).toEqual([]);
  });
  it("without the requirement it still joins by request (the old way), and split() takes it out again", () => {
    const { queue, parent } = rig2();
    const a = queue.file({ repo: "home", code: "EX-S92", title: "One record of a finish", urgent: false, words: "vn_0b0b0b02", requestIds: ["vn_0b0b0b02"] });
    expect(a.id).toBe(parent.id);
    expect(queue.split(parent.id, "home/EX-S92", "it names R1, a requirement of its own")).toBe(true);
    expect(queue.get(parent.id)!.also).toEqual([]);
    expect(queue.resolve("home/EX-S92")).toBeUndefined();
    const b = queue.file({ repo: "home", code: "EX-S92", title: "One record of a finish", req: "R1", urgent: false, words: "vn_0b0b0b02", requestIds: ["vn_0b0b0b02"] });
    expect(b.id).toBe("home/EX-S92");
    expect(b.topic).toBe("req:R1");
    // the parent's own row is never split off itself, nor a row a judge folded (it keeps its own closed ticket)
    expect(queue.split(parent.id, parent.id, "x")).toBe(false);
  });
});

describe("the Librarian at intake calls the one judge (scripts/librarian.py) with the one ruled-out list", () => {
  const judge = (words: string, objectives: string[]) =>
    objectives.includes("where-to-live") && /Germany/.test(words) && /best|fits?/.test(words) ? { kind: "back" as const, why: "it offers what he ruled out: Germany (heat, where-to-live Requirements chapter)" } : { kind: "save" as const, why: "nothing contradicts" };
  function rigJ() {
    const db = openDb(":memory:");
    const clock = () => new Date(T0);
    const queue = createTicketQueue(db, { now: clock });
    const calls: string[][] = [];
    const lib = createLibrarian(db, queue, { now: clock, judge: (w, o) => (calls.push(o), judge(w, o)) });
    return { queue, lib, calls };
  }

  it("a team ticket that offers what he ruled out is sent back to its worker on the ticket", () => {
    const { lib, queue } = rigJ();
    const r = lib.rule({ request: "row:OX-S20", words: "Germany fits best for the house", at: "2026-12-12T16:00:00Z", by: "team", repo: "one-offs", code: "OX-S20", title: "Germany fits best", objectives: ["where-to-live"] });
    expect(r.why).toMatch(/sent back: it offers what he ruled out: Germany/);
    expect(queue.get("one-offs/OX-S20")?.comments.map((c) => c.text).join(" ")).toMatch(/Sent back: .*Germany.*quote his newer word/);
  });

  it("R16: his own newest word that brings it back wins, and the clash is named once on the ticket", () => {
    const { lib, queue } = rigJ();
    const r = lib.rule({ request: "vn_1a1a1a01", words: "Actually Germany fits best now, look again", at: "2026-12-12T16:00:00Z", by: "him", repo: "one-offs", code: "OX-S21", title: "Germany again", objectives: ["where-to-live"] });
    expect(r.kind).toBe("new");
    expect(r.why).toMatch(/his newest word wins over his older ruling: Germany/);
    expect(queue.get("one-offs/OX-S21")?.comments.filter((c) => /newest word wins/.test(c.text))).toHaveLength(1);
  });

  it("words with nothing ruled out pass untouched, and a one-off objective is never judged", () => {
    const { lib, queue, calls } = rigJ();
    const r = lib.rule({ request: "vn_1a1a1a02", words: "Find a phone case", at: "2026-12-12T16:00:00Z", by: "him", repo: "one-offs", code: "OX-S22", title: "A phone case" });
    expect(r.why).not.toMatch(/sent back|newest word wins/);
    expect(calls.flat().some((o) => o.startsWith("one-off: "))).toBe(false);
    expect(queue.get("one-offs/OX-S22")?.comments ?? []).toHaveLength(0);
  });

  it("the real judge: scripts/librarian.py reads an objective's ruled-out list", async () => {
    const { scriptJudge } = await import("../src/tickets/librarian.js");
    const path = await import("node:path");
    const home = path.resolve(__dirname, "../../../..");
    const v = scriptJudge(() => home)("Germany is the best fit for the house", ["buy-house"]);
    expect(v?.kind).toBe("back");
    expect(v?.why).toMatch(/Germany/);
    expect(scriptJudge(() => home)("A phone case", ["buy-house"])?.kind).toBe("save");
  });
});

describe("the Librarian at intake, every way in (blueprint step 5, every way in)", () => {
  // 15 Dec: 5 of 10 of his requests filed in 24 h had no ruling; each sat on a row written straight into a spine
  // (an objective manager's station, a call's follow-up), which the ticket watcher imports with his request ids.
  it("a request on a row the watcher imported gets its ruling once the desk had its 10 minutes", () => {
    const { lib, queue, tick } = rig();
    queue.file({ urgent: false, repo: "acme", code: "E907-S3", title: "Audit why the steps are not live", words: "vn_0d0d0d01 his words", requestIds: ["vn_0d0d0d01"], imported: true, filedAt: "2026-12-12T16:30:00Z" });
    expect(lib.sweepFiled()).toBe(0); // the desk goes first
    tick(11);
    expect(lib.sweepFiled()).toBe(1);
    const [r] = lib.rulings({ request: "vn_0d0d0d01" });
    expect(r.kind).toBe("new");
    expect(r.target).toBe("acme/E907-S3");
    expect(lib.sweepFiled()).toBe(0); // one request, one ruling
  });

  it("one request on two rows a call dispatched gets one ruling, on the first ticket filed for it", () => {
    const { lib, queue, tick } = rig();
    queue.file({ urgent: false, repo: "acme", code: "E907-S4", title: "First station of his call", requestIds: ["call_0e0e0e01"], imported: true, filedAt: "2026-12-12T16:00:00Z" });
    queue.file({ urgent: false, repo: "acme", code: "E907-S5", title: "Second station of his call Req: R4", requestIds: ["call_0e0e0e01"], imported: true, filedAt: "2026-12-12T16:40:00Z" });
    expect(lib.sweepFiled()).toBe(0);
    tick(11);
    expect(lib.sweepFiled()).toBe(1);
    const [r] = lib.rulings({ request: "call_0e0e0e01" });
    expect(r.kind).toBe("new");
    expect(r.target).toBe("acme/E907-S4");
  });

  it("the desk's ruling, when it comes first, is kept; test tickets are never ruled", () => {
    const { lib, queue, tick } = rig();
    queue.file({ urgent: false, repo: "acme", code: "E907-S6", title: "His fix", requestIds: ["vn_0f0f0f01"], imported: true });
    queue.file({ urgent: false, repo: "acme-test", code: "E907-S7", title: "canary", requestIds: ["vn_0f0f0f02"], test: true });
    expect(lib.sweepFiled()).toBe(0);
    lib.rule({ request: "vn_0f0f0f01", words: "fix it", at: "2026-12-12T16:59:00Z", by: "him", repo: "acme", code: "E907-S6", reading: { kind: "new", why: "the desk filed E907-S6 for it" } });
    tick(11);
    expect(lib.sweepFiled()).toBe(0);
    expect(lib.rulings({ request: "vn_0f0f0f01" })).toHaveLength(1);
    expect(lib.rulings({ request: "vn_0f0f0f02" })).toHaveLength(0);
  });
});
