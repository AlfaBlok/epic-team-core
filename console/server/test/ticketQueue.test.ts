import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDb } from "../src/db.js";
import type { ReadConfig } from "../src/routes/read.js";
import { createTicketQueue, holdLimitMs, MAX_TRIES, STEP_MIN, TOTAL_MIN, type QueueTicket } from "../src/tickets/ticketQueue.js";
import { urgentFromQueue } from "../src/review/urgentInWork.js";
import { HELD_LATE_MS, heldPastLimit, keep, LANDED_NOTE, type KeepItem } from "../src/review/kept.js";
import { reachedInboxAt } from "../src/review/inboxSince.js";

/**
 * E948-S294 (the owner, 7 Dec: "a single ticket for a card exists in the database ... we keep updating the status of
 * this ticket ... the lifecycle of a ticket"; "FULLY ROBUST, EXTREMELY SIMPLE FLOW"): one row per ticket, a deadline per
 * step (urgent 1/15/4 = 20 min, normal 10/200/30 = 4 h), three tries, then the stuck list.
 */
const T0 = Date.parse("2026-12-07T20:00:00Z");
function q0(start = T0) {
  const db = openDb(":memory:");
  let now = start;
  const q = createTicketQueue(db, { now: () => new Date(now) });
  return { db, q, at: (min: number) => (now = start + min * 60_000), now: () => new Date(now) };
}
const min = (iso: string | undefined) => (Date.parse(iso!) - T0) / 60_000;

describe("the ticket queue table (E948-S294)", () => {
  it("files once, idempotent, and never downgrades urgency", () => {
    const { q } = q0();
    const a = q.file({ repo: "acme/one-offs", code: "E907-S11", title: 'URGENT: a laptop "get me three laptops today" (request vn_abc1234)', urgent: true });
    expect(a).toMatchObject({ id: "one-offs/E907-S11", urgency: "urgent", state: "received", attempts: 0, hisWords: "get me three laptops today", requestIds: ["vn_abc1234"] });
    const b = q.file({ repo: "one-offs", code: "E907-S11", title: "a laptop", urgent: false, requestIds: ["ch_0011223344"] });
    expect(b.urgency).toBe("urgent");
    expect(b.requestIds).toEqual(["vn_abc1234", "ch_0011223344"]);
    expect(q.list({ test: true })).toHaveLength(1);
    // normal goes up to urgent, the due time pulled in
    q.file({ repo: "one-offs", code: "E907-S12", title: "a list", urgent: false });
    expect(min(q.get("one-offs/E907-S12")!.dueAt)).toBe(TOTAL_MIN.normal);
    const up = q.file({ repo: "one-offs", code: "E907-S12", title: "a list", urgent: true });
    expect(up.urgency).toBe("urgent");
    expect(min(up.dueAt)).toBe(20);
    expect(min(up.deadlineAt)).toBe(1);
  });

  it("the step deadlines: urgent 1, 15, 4 (20 in all); normal 10, 200, 30 (4 h)", () => {
    expect(STEP_MIN.urgent).toEqual({ received: 1, working: 15, answer_ready: 4 });
    expect(STEP_MIN.normal).toEqual({ received: 10, working: 200, answer_ready: 30 });
    for (const [urgent, steps] of [[true, [1, 16, 20]], [false, [10, 210, 240]]] as const) {
      const { q, at } = q0();
      const k = q.file({ repo: "r", code: "E908-S1", title: "x", urgent }).id;
      expect(min(q.get(k)!.deadlineAt)).toBe(steps[0]);
      at(0.5);
      expect(min(q.observe(k, { state: "working" })!.deadlineAt)).toBe(steps[1]); // an early finish gives its slack on
      at(2);
      expect(min(q.observe(k, { state: "answer_ready" })!.deadlineAt)).toBe(steps[2]);
      at(3);
      const inbox = q.observe(k, { state: "in_inbox", cardId: "rv_1" })!;
      expect(inbox.deadlineAt).toBeUndefined();
      expect(min(inbox.inboxAt)).toBe(3);
    }
  });

  it("observe: forward moves; back (sent back) resets tries with a fresh clock; in_inbox stamps once; closed closes", () => {
    const { q, at } = q0();
    const k = q.file({ repo: "r", code: "E908-S1", title: "x", urgent: true }).id;
    at(5);
    q.retry(k, new Date(T0 + 5 * 60_000));
    expect(q.get(k)!.staleSince).toBeDefined();
    const w = q.observe(k, { state: "working", owner: "run_1" })!;
    expect(w).toMatchObject({ state: "working", owner: "run_1", attempts: 1 });
    expect(w.staleSince).toBeUndefined();
    expect(min(w.deadlineAt)).toBe(16);
    at(10);
    q.observe(k, { state: "in_inbox" });
    at(12);
    q.observe(k, { state: "working" }); // he sent it back
    const back = q.get(k)!;
    expect(back).toMatchObject({ state: "working", attempts: 0 });
    expect(min(back.deadlineAt)).toBe(12 + 15);
    at(14);
    expect(min(q.observe(k, { state: "in_inbox" })!.inboxAt)).toBe(10); // first time only
    at(15);
    const c = q.observe(k, { state: "closed" })!;
    expect(c.state).toBe("closed");
    expect(min(c.closedAt)).toBe(15);
    expect(q.events(k).map((e) => e.to)).toEqual(["received", "received", "working", "in_inbox", "working", "in_inbox", "closed"]);
  });

  it("updated_at changes on every write", () => {
    const { q, at } = q0();
    const k = q.file({ repo: "r", code: "E908-S1", title: "x", urgent: true }).id;
    at(1);
    expect(min(q.observe(k, { state: "working" })!.updatedAt)).toBe(1);
    at(2);
    expect(min(q.observe(k, { state: "working" })!.updatedAt)).toBe(1); // nothing changed
    expect(min(q.comment(k, { by: "card_qc", text: "checked" })!.updatedAt)).toBe(2);
    at(3);
    expect(min(q.retry(k, new Date(T0 + 3 * 60_000))!.row.updatedAt)).toBe(3);
  });

  it("due(): urgent first, then the oldest deadline; retry renews and the third miss goes on the stuck list", () => {
    const { q, at } = q0();
    const n = q.file({ repo: "r", code: "E908-S1", title: "normal", urgent: false }).id;
    const u = q.file({ repo: "r", code: "E908-S2", title: "urgent", urgent: true }).id;
    at(30);
    const t = new Date(T0 + 30 * 60_000);
    expect(q.due(t).map((x) => x.id)).toEqual([u, n]);
    const r1 = q.retry(u, t)!;
    expect(r1.dead).toBe(false);
    expect(min(r1.row.deadlineAt)).toBe(31);
    expect(q.due(t).map((x) => x.id)).toEqual([n]);
    q.retry(u, t);
    const r3 = q.retry(u, t)!;
    expect(r3.dead).toBe(true);
    expect(r3.row.attempts).toBe(MAX_TRIES);
    expect(r3.row.deadAt).toBeDefined();
    at(300);
    expect(q.due(new Date(T0 + 300 * 60_000)).map((x) => x.id)).toEqual([n]);
  });

  it("comments: capped, trimmed, 404 for an unknown ticket", () => {
    const { q } = q0();
    const k = q.file({ repo: "r", code: "E908-S1", title: "x", urgent: true }).id;
    for (let i = 0; i < 25; i++) q.comment(k, { by: "check", text: `note ${i} ${"x".repeat(400)}` });
    const c = q.get(k)!.comments;
    expect(c).toHaveLength(20);
    expect(c[19].text.length).toBe(300);
    expect(q.comment("r/NOPE", { by: "x", text: "y" })).toBeUndefined();
    expect(q.comment(k, { by: "x", text: "   " })).toBeUndefined();
  });

  it("summary: the urgent requests late and lost (key result: lost = 0); TEST rows never count", () => {
    const { q, at } = q0();
    const onTime = q.file({ repo: "r", code: "E908-S1", title: "a", urgent: true }).id;
    const late = q.file({ repo: "r", code: "E908-S2", title: "b", urgent: true }).id;
    q.file({ repo: "r", code: "E908-S3", title: "c", urgent: true }); // never arrives
    q.file({ repo: "r", code: "E908-S4", title: "d", urgent: true, test: true });
    q.file({ repo: "r", code: "E908-S5", title: "e", urgent: false });
    at(10);
    q.observe(onTime, { state: "in_inbox" });
    at(30);
    q.observe(late, { state: "in_inbox" });
    at(20 + 4 * 60 + 1);
    const s = q.summary();
    expect(s).toMatchObject({ urgent: 3, inInbox: 2, late: 2, lost: 1 });
    expect(s.rows.find((r) => r.lost)?.id).toBe("r/E908-S3");
  });

  it("holdLimitMs: an urgent card's hold is its answer_ready step, every other card's 30 minutes", () => {
    expect(holdLimitMs(true)).toBe(4 * 60_000);
    expect(holdLimitMs(false)).toBe(30 * 60_000);
    expect(HELD_LATE_MS).toBe(30 * 60_000);
    expect(reachedInboxAt({ entered: "2026-12-07T20:00:00Z", gatePassed: "2026-12-07T20:20:00Z", holdMs: holdLimitMs(true) })).toBe("2026-12-07T20:04:00.000Z");
  });

  it("a held urgent card lands after 4 minutes, a normal one only after 30; the note names no minutes", () => {
    const db = openDb(":memory:");
    let now = new Date("2026-12-07T20:00:00Z");
    const d = { db, now: () => now, statusOf: () => "review", pressedSince: () => false };
    const item = (urgent: boolean): KeepItem => ({
      id: urgent ? "rv_u" : "rv_n",
      ref: urgent ? "E907-S11" : "E907-S12",
      repo: "one-offs",
      path: "docs/spines/root.md",
      title: "Phones (request vn_28d7b08a)",
      status: "review",
      state: "pending_live",
      verdict: { kind: "fails-qc", reason: "not what he asked" } as KeepItem["verdict"],
      face: { about: "Phones", ...(urgent ? { ready: { why: "urgent" } } : {}), evidence: { url: "https://shop.example/x" } },
    });
    keep(d, [], [item(true), item(false)]);
    now = new Date("2026-12-07T20:05:00Z");
    const out = keep(d, [], [item(true), item(false)]);
    const u = out.find((i) => i.id === "rv_u") as KeepItem & { landed?: { note: string } };
    expect(u.verdict.kind).toBe("card");
    expect(u.landed?.note).toBe(LANDED_NOTE);
    expect(LANDED_NOTE).not.toMatch(/30/);
    expect(out.find((i) => i.id === "rv_n")?.kept?.kind).toBe("checking");
    expect(heldPastLimit(db, "", "rv_u", now, holdLimitMs(true))).toBe(true);
    expect(heldPastLimit(db, "", "rv_n", now)).toBe(false);
  });
});

describe("one topic, one ticket, one card (E948-S294, the owner 7 Dec ~20:45Z)", () => {
  const topicOf = (r: { title: string }) => (/phone/i.test(r.title) ? "milan-phone" : "");
  it("a second ask on the same open topic is a new round on that ticket, urgent if any part is", () => {
    const db = openDb(":memory:");
    const q = createTicketQueue(db, { now: () => new Date(T0), topicOf });
    const a = q.file({ repo: "one-offs", code: "E907-S11", title: "Phone shortlist", urgent: false });
    const b = q.file({ repo: "one-offs", code: "E907-S12", title: "URGENT: phone stock in Milan (request vn_aa11bb22)", urgent: true, words: "which one is in stock" });
    expect(b.id).toBe(a.id);
    expect(b.mergedFrom).toBe("one-offs/E907-S12");
    expect(q.list({ test: true })).toHaveLength(1);
    const t = q.get(a.id)!;
    expect(t).toMatchObject({ topic: "milan-phone", rounds: 1, urgency: "urgent", also: ["one-offs/E907-S12"], requestIds: ["vn_aa11bb22"] });
    expect(t.comments[0]).toMatchObject({ by: "queue", text: expect.stringMatching(/^New ask on this topic: E907-S12 URGENT: phone stock.*His words: "which one is in stock"/) });
    expect(q.events(a.id).at(-1)?.why).toBe("same topic: E907-S12");
    // the folded row resolves to the ticket; filing it again changes nothing
    expect(q.resolve("one-offs/E907-S12")).toBe(a.id);
    expect(q.file({ repo: "one-offs", code: "E907-S12", title: "phone", urgent: false }).rounds).toBe(1);
  });
  it("a closed ticket's topic starts a new ticket; TEST rows never merge", () => {
    const db = openDb(":memory:");
    const q = createTicketQueue(db, { now: () => new Date(T0), topicOf });
    const a = q.file({ repo: "r", code: "E908-S1", title: "phone", urgent: false });
    q.observe(a.id, { state: "closed" });
    expect(q.file({ repo: "r", code: "E908-S2", title: "phone again", urgent: false }).id).toBe("r/E908-S2");
    expect(q.file({ repo: "r", code: "T990-C1", title: "TEST phone", urgent: true, test: true }).id).toBe("r/T990-C1");
    expect(q.get("r/E908-S2")!.rounds).toBe(0);
  });
});

describe("GET /api/urgent/in-work from the queue (E948-S294)", () => {
  const row = (p: Partial<QueueTicket>): QueueTicket => ({
    id: "one-offs/E907-S11",
    repo: "one-offs",
    code: "E907-S11",
    spine: "docs/spines/root.md",
    title: "URGENT: three light laptops he can buy today: long battery",
    hisWords: "",
    urgency: "urgent",
    state: "working",
    stateSince: "2026-12-07T20:01:00.000Z",
    owner: "run_f1af4337",
    comments: [],
    updatedAt: "2026-12-07T20:01:00.000Z",
    dueAt: "2026-12-07T20:20:00.000Z",
    deadlineAt: "2026-12-07T20:16:00.000Z",
    attempts: 0,
    filedAt: "2026-12-07T20:00:00.000Z",
    requestIds: [],
    test: false,
    topic: "",
    rounds: 0,
    also: [],
    ...p,
  });
  it("keeps the shape, maps the stage, due 20 minutes from filing, late with its tries", () => {
    const on = urgentFromQueue([row({})], { now: Date.parse("2026-12-07T20:10:00Z") });
    expect(on).toEqual([
      expect.objectContaining({ repo: "one-offs", code: "E907-S11", name: "Three light laptops he can buy today", stage: "in work", stageText: "A worker is on it", worker: "run_f1af4337", filedAt: "2026-12-07T20:00:00.000Z", dueAt: "2026-12-07T20:20:00.000Z", spine: "docs/spines/root.md", state: "working", deadlineAt: "2026-12-07T20:16:00.000Z", attempts: 0, dead: false }),
    ]);
    expect(on[0].late).toBeUndefined();
    const late = urgentFromQueue([row({ attempts: 2, staleSince: "2026-12-07T20:16:00.000Z", deadlineAt: "2026-12-07T20:31:00.000Z" })], { now: Date.parse("2026-12-07T20:20:00Z") })[0];
    expect(late.late?.why).toBe("The worker is still on it and needs more time. Tried again 2 of 3.");
    const dead = urgentFromQueue([row({ state: "answer_ready", attempts: 3, staleSince: "x", deadAt: "2026-12-07T20:40:00.000Z" })], { now: Date.parse("2026-12-07T20:41:00Z") })[0];
    expect(dead.stage).toBe("checking");
    expect(dead.late?.why).toMatch(/Tried again 3 of 3\. It is on the stuck list; the team was woken\.$/);
    expect(urgentFromQueue([row({ state: "received" })])[0].stage).toBe("filed");
  });
  it("leaves out normal, in-inbox and closed tickets, and TEST tickets unless asked", () => {
    expect(urgentFromQueue([row({ urgency: "normal" }), row({ state: "in_inbox" }), row({ state: "closed" })])).toEqual([]);
    expect(urgentFromQueue([row({ test: true })])).toEqual([]);
    expect(urgentFromQueue([row({ test: true })], { test: true })).toHaveLength(1);
  });
});

describe("the queue routes (E948-S294)", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true });
  });
  it("GET /api/tickets/queue lists rows, summary and limits; POST comments annotates (201), 404 unknown, 400 empty", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "console-ticket-queue-"));
    roots.push(root);
    const db = openDb(path.join(root, "c.db"));
    const read: ReadConfig = { reposRoot: root, seatsFile: path.join(root, "seats.json"), listThreads: async () => [], spines: async () => { throw new Error("none"); } };
    const app = createApp(db, { read, browser: { browserUrl: "http://127.0.0.1:9" }, readModel: { mode: "in-process", tickMs: 0, drift: { everyMs: 3600_000, firstAfterMs: 3600_000, confirmAfterMs: 0, alert: true } } });
    const q = createTicketQueue(db);
    q.file({ repo: "one-offs", code: "E907-S11", spine: "docs/spines/root.md", title: "URGENT: phones", urgent: true });
    q.file({ repo: "one-offs", code: "T901-S1", title: "TEST canary", urgent: true, test: true });
    const list = (await (await app.request("/api/tickets/queue?open=1&urgent=1")).json()) as { rows: QueueTicket[]; summary: { urgent: number }; limits: { totalMin: { urgent: number } }; watch: unknown };
    expect(list.rows.map((r) => r.id)).toEqual(["one-offs/E907-S11"]);
    expect(list.summary.urgent).toBe(1);
    expect(list.limits.totalMin.urgent).toBe(20);
    expect(list.watch).toBeNull();
    const withTest = (await (await app.request("/api/tickets/queue?test=1")).json()) as { rows: QueueTicket[] };
    expect(withTest.rows).toHaveLength(2);
    const post = (p: string, b: unknown) => app.request(p, { method: "POST", headers: { "content-type": "application/json", "x-console-run": "run_abc" }, body: JSON.stringify(b) });
    const ok = await post("/api/tickets/queue/one-offs/E907-S11/comments", { by: "card_qc", text: "its screenshot is missing" });
    expect(ok.status).toBe(201);
    expect(((await ok.json()) as { ticket: QueueTicket }).ticket.comments).toEqual([expect.objectContaining({ by: "card_qc", text: "its screenshot is missing" })]);
    expect((await post("/api/tickets/queue/one-offs/NOPE/comments", { by: "x", text: "y" })).status).toBe(404);
    expect((await post("/api/tickets/queue/one-offs/E907-S11/comments", { by: "x", text: " " })).status).toBe(400);
    const one = (await (await app.request("/api/tickets/queue/one-offs/E907-S11")).json()) as { ticket: QueueTicket; events: unknown[] };
    expect(one.ticket.comments).toHaveLength(1);
    expect(one.events.length).toBeGreaterThan(0);
    expect((await app.request("/api/tickets/queue/one-offs/NOPE")).status).toBe(404);
    db.close();
  });
});
