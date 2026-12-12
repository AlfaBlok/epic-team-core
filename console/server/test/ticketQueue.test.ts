import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDb } from "../src/db.js";
import type { ReadConfig } from "../src/routes/read.js";
import { backfillRoundWords, backfillRounds, candidates, contentWords, createTicketQueue, holdLimitMs, MAX_TRIES, namedThings, sameTopicOf, STEP_MIN, TOTAL_MIN, type QueueTicket } from "../src/tickets/ticketQueue.js";
import { ownerName } from "../src/identity.js";
import { cleanRoundName, nameRounds, roundNameOf } from "../src/tickets/roundName.js";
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
    expect(min(q.observe(k, { state: "in_inbox" })!.inboxAt)).toBe(14); // E948-S148: this round's card, not the first round's
    at(15);
    const c = q.observe(k, { state: "closed" })!;
    expect(c.state).toBe("closed");
    expect(min(c.closedAt)).toBe(15);
    expect(q.events(k).map((e) => e.to)).toEqual(["received", "received", "working", "in_inbox", "working", "in_inbox", "closed"]);
  });

  it("R2b: a ticket first read as closed whose card is then seen in his inbox gets that inbox minute", () => {
    const { q, at } = q0();
    const k = q.file({ repo: "r", code: "E908-S9", title: "x", urgent: true }).id;
    q.observe(k, { state: "closed", why: "imported" });
    at(14);
    expect(min(q.observe(k, { state: "in_inbox" })!.inboxAt)).toBe(14);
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
    // E948-S313: a normal ticket is one with no urgent label either (an URGENT title is urgent before the queue catches up)
    expect(urgentFromQueue([row({ urgency: "normal", title: "Three light laptops he can buy" }), row({ state: "in_inbox" }), row({ state: "closed" })])).toEqual([]);
    expect(urgentFromQueue([row({ urgency: "normal" })])).toHaveLength(1);
    expect(urgentFromQueue([row({ test: true })])).toEqual([]);
    expect(urgentFromQueue([row({ test: true })], { test: true })).toHaveLength(1);
  });
});

/**
 * E948-S148 (the owner, 8 Dec 16:01Z, on E907-S27's grey line "asked 20 h ago": "how long has it been working on? since the
 * latest request like the request that triggered the work not their original request of like version one of the card").
 * E907-S27's shape: filed 7 Dec 19:02Z, its card in his inbox, his new request on it 20 h later, back in work.
 */
describe("every age runs from the round his newest request started (E948-S148)", () => {
  const FILED = Date.parse("2026-12-07T19:02:00Z");
  const H = 60 * 60_000;
  const M = 60_000;
  function oo27() {
    const db = openDb(":memory:");
    let now = FILED;
    const q = createTicketQueue(db, { now: () => new Date(now) });
    const set = (t: number) => (now = t);
    const k = q.file({ repo: "one-offs", code: "E907-S27", title: "URGENT: alternatives to the POCO X8 Pro Max he can get in Italy now", urgent: true, filedAt: "2026-12-07T19:02:00Z" }).id;
    set(FILED + 5 * M);
    q.observe(k, { state: "working", owner: "run_aaaaaaaa" });
    set(FILED + 13 * M);
    q.observe(k, { state: "in_inbox", cardId: "rv_1" });
    return { db, q, k, set };
  }

  it("his new request 20 h later: asked, due, the step clock and the inbox minute all start from it", () => {
    const { q, k, set } = oo27();
    expect(q.get(k)!.roundAt).toBe("2026-12-07T19:02:00.000Z");
    // 8 Dec 15:38Z his note on the card, 15:39Z the row is back in work
    set(FILED + 20 * H + 36 * M);
    q.comment(k, { by: "review gate", text: "Reached you before its check passed" });
    set(FILED + 20 * H + 36 * M + 30_000);
    q.comment(k, { by: ownerName(), text: "which of these phones has eSIM?" });
    set(FILED + 20 * H + 37 * M);
    const w = q.observe(k, { state: "working", owner: "run_bbbbbbbb" })!;
    expect(w.filedAt).toBe("2026-12-07T19:02:00.000Z"); // the ticket's first request stays
    expect(w.roundAt).toBe("2026-12-08T15:38:30.000Z"); // his newest request, not the review gate's line
    expect(w.dueAt).toBe("2026-12-08T15:58:30.000Z"); // 20 minutes from his request
    expect(w.deadlineAt).toBe("2026-12-08T15:54:00.000Z"); // its working step: 15 minutes from the reopen, inside the round's 1 + 15
    const line = urgentFromQueue([w], { now: Date.parse("2026-12-08T15:45:00Z") })[0];
    expect(line.askedAt).toBe("2026-12-08T15:38:30.000Z");
    expect(line.late).toBeUndefined(); // 7 minutes into its round: not late
    // its next step keeps the round's clock (20 minutes from his request), and its card's inbox minute is this round's
    set(FILED + 20 * H + 50 * M);
    expect(q.observe(k, { state: "answer_ready" })!.deadlineAt).toBe("2026-12-08T15:58:30.000Z");
    set(FILED + 20 * H + 55 * M);
    const inbox = q.observe(k, { state: "in_inbox" })!;
    expect(inbox.inboxAt).toBe("2026-12-08T15:57:00.000Z");
    const sum = q.summary(new Date(Date.parse("2026-12-08T16:00:00Z")));
    expect(sum.late).toBe(0); // in his inbox before this round's due time
  });

  it("a reopen with no word of his on the ticket starts the round at the reopen", () => {
    const { q, k, set } = oo27();
    set(FILED + 20 * H + 37 * M);
    const w = q.observe(k, { state: "working" })!;
    expect(w.roundAt).toBe("2026-12-08T15:39:00.000Z");
    expect(w.dueAt).toBe("2026-12-08T15:59:00.000Z");
  });

  it("a card the gate sends back before it reaches him stays in its round", () => {
    const db = openDb(":memory:");
    let now = FILED;
    const q = createTicketQueue(db, { now: () => new Date(now) });
    const k = q.file({ repo: "one-offs", code: "E907-S28", title: "URGENT: x", urgent: true }).id;
    now = FILED + 10 * M;
    q.observe(k, { state: "answer_ready" });
    now = FILED + 12 * M;
    const back = q.observe(k, { state: "working" })!;
    expect(back.roundAt).toBe(back.filedAt);
    expect(back.dueAt).toBe("2026-12-07T19:22:00.000Z");
  });

  it("a ticket kept before rounds were counted gets its round from its last move back from his inbox", () => {
    const { db, q, k, set } = oo27();
    set(FILED + 20 * H + 37 * M);
    q.observe(k, { state: "working" });
    set(FILED + 21 * H);
    q.observe(k, { state: "answer_ready" });
    set(FILED + 21 * H + 4 * M);
    q.observe(k, { state: "in_inbox" });
    // what production held on 8 Dec 16:06Z: no round, due and inbox minute still from 7 Dec
    db.prepare("UPDATE ticket_queue SET round_at = NULL, due_at = '2026-12-07T19:22:00.000Z', inbox_at = '2026-12-07T19:15:26.000Z' WHERE key = ?").run(k);
    backfillRounds(db);
    const t = q.get(k)!;
    expect(t.roundAt).toBe("2026-12-08T15:39:00.000Z");
    expect(t.dueAt).toBe("2026-12-08T15:59:00.000Z");
    expect(t.inboxAt).toBe("2026-12-08T16:06:00.000Z");
    // a first-round ticket is left as it was
    const one = q.file({ repo: "r", code: "E908-S9", title: "x", urgent: true }).id;
    db.prepare("UPDATE ticket_queue SET round_at = NULL WHERE key = ?").run(one);
    const before = q.get(one)!;
    backfillRounds(db);
    expect(q.get(one)!).toMatchObject({ roundAt: before.filedAt, dueAt: before.dueAt });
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

describe("is this ticket like an open one? a suggester, never a fold (E948-S294, the owner 7 Dec 20:54Z)", () => {
  const PHONE = [
    "URGENT: alternatives to the POCO X8 Pro Max and OnePlus 15 he can actually buy today in Milan",
    "URGENT: more phone options, none offered so far is good enough",
    "URGENT, today: a phone in his hand today in Milan",
    "Vivo X300 vs OnePlus 15 vs Oppo Find X9 Pro side by side",
  ];
  const tk = (title: string, p: Partial<QueueTicket> = {}) => ({ code: "E907-S20", title, hisWords: "", also: [] as string[], ...p });
  it("follow-up of the ticket's row or a folded row: 0.95", () => {
    expect(sameTopicOf({ title: `${PHONE[1]} (follow-up of E907-S20)` }, tk(PHONE[0]))).toEqual({ score: 0.95, why: "follow-up of E907-S20" });
    expect(sameTopicOf({ title: `${PHONE[2]}, follow-up of E907-S21` }, tk(PHONE[0], { also: ["one-offs/E907-S21"] }))?.why).toBe("follow-up of E907-S21");
  });
  it("same page only for a page of its own (host:port, docs/pages, port): never the console's screens or /sets/, /inbox, /deck", () => {
    expect(sameTopicOf({ title: "phones, see http://10.0.0.5:8411/compare?x=1" }, tk("shortlist http://10.0.0.5:8411/compare/"))).toEqual({ score: 0.9, why: "same page 10.0.0.5:8411/compare" });
    expect(sameTopicOf({ title: "update docs/pages/milan-phones" }, tk("a", { hisWords: "on docs/pages/milan-phones please" }))?.score).toBe(0.9);
    expect(sameTopicOf({ title: "the page on port 8411 is stale" }, tk("phones, port 8411"))?.why).toBe("same page port 8411");
    // the live wrong pair: two asks linking one shared console page
    expect(sameTopicOf({ title: "URGENT: three simple blueprints", link: "https://console.example/sets/one-engine" }, tk("A returning caller is known by name", { cardLink: "https://console.example/sets/one-engine?x=1" }))).toBeUndefined();
    expect(sameTopicOf({ title: "x http://127.0.0.1:18750/inbox" }, tk("y http://127.0.0.1:18750/inbox"))).toBeUndefined();
    expect(sameTopicOf({ title: "x http://10.0.0.5:8411/deck/1" }, tk("y http://10.0.0.5:8411/deck/1"))).toBeUndefined();
  });
  it("named things (≥ 2) or ≥ 3 shared words with Jaccard ≥ 0.3: suggested, scored under 0.9", () => {
    expect(sameTopicOf({ title: "URGENT: light laptops with a long battery he can buy (request vn_abc12345)" }, tk("Light laptops, long battery, under budget Core: reuses one-offs"))).toEqual({ score: 0.63, why: "same words: light laptop long battery" });
    expect(sameTopicOf({ title: PHONE[3] }, tk(PHONE[0]))?.why).toBe("same named things: oneplus 15, pro");
    expect([...contentWords(PHONE[0])]).toEqual(["alternative", "poco", "pro", "max", "oneplu", "buy", "milan"]);
    expect([...namedThings(PHONE[3])]).toEqual(["vivo", "x300", "oneplus 15", "oppo", "find", "x9", "pro"]);
  });
  it("not suggested: unrelated tickets, two different inbox bugs, the phone series without a shared name or link", () => {
    const no: [string, string][] = [
      ["URGENT: the desk chat history jumps from 27 min ago to a week ago", PHONE[0]],
      ["URGENT: his own camper van decision", PHONE[2]],
      ["Which camper van to buy, where and why", PHONE[0]],
      ["Which camper van to buy, where and why", "URGENT: his own camper van decision"],
      ["URGENT: the inbox shows the same card twice after Approve", "URGENT: inbox Approve button does nothing on his phone"],
      [PHONE[1], PHONE[0]],
      [PHONE[2], PHONE[1]],
    ];
    for (const [a, b] of no) expect(sameTopicOf({ title: a }, tk(b)), `${a} | ${b}`).toBeUndefined();
  });
  it("candidates: open, non-TEST only, best first then oldest, at most max, with the ticket's face", () => {
    const base = { repo: "one-offs", hisWords: "", urgency: "urgent", state: "working", stateSince: "", owner: "run_1", updatedAt: "u", dueAt: "", attempts: 0, topic: "", rounds: 0 } as const;
    const t = (code: string, title: string, p: Partial<QueueTicket> = {}): QueueTicket => ({ ...base, id: `one-offs/${code}`, code, title, filedAt: "2026-12-07T20:00:00Z", test: false, comments: [], requestIds: [], also: [], ...p });
    const open = [t("E907-S22", "Light laptops long battery", { filedAt: "2026-12-07T21:00:00Z" }), t("E907-S21", "Light laptops long battery"), t("E907-S23", "light laptops long battery", { test: true }), t("E907-S24", "light laptops long battery", { state: "closed" })];
    const c = candidates({ title: "light laptops, long battery (follow-up of E907-S22)" }, open);
    expect(c.map((x) => [x.ticket.id, x.score])).toEqual([["one-offs/E907-S22", 0.95], ["one-offs/E907-S21", 0.8]]);
    expect(c[0].ticket).toEqual({ id: "one-offs/E907-S22", repo: "one-offs", code: "E907-S22", title: "Light laptops long battery", state: "working", owner: "run_1", urgency: "urgent", updatedAt: "u" });
    expect(candidates({ title: "light laptops long battery" }, open, 1)).toHaveLength(1);
    expect(candidates({ title: "a camper van" }, open)).toEqual([]);
  });
});

describe("file() never folds by itself; fold() is a judge's (E948-S294)", () => {
  it("without a topic, a follow-up or the very same words still get their own ticket; the live wrong pairs are suggested at most", () => {
    const { q } = q0();
    q.file({ repo: "one-offs", code: "E907-S20", title: "Alternatives to the POCO X8 Pro Max he can buy in Milan", urgent: false });
    expect(q.file({ repo: "one-offs", code: "E907-S21", title: "URGENT: more phone options (follow-up of E907-S20)", urgent: true }).id).toBe("one-offs/E907-S21");
    const ms = q.file({ repo: "one-offs", code: "E907-S30", title: "Fill the Microsoft for Startups form as the company on his laptop", urgent: true });
    expect(q.file({ repo: "one-offs", code: "E907-S31", title: "Fill the Acme Accelerator late application form as the company on his laptop", urgent: true }).id).toBe("one-offs/E907-S31");
    expect(q.list()).toHaveLength(4);
    expect(q.get(ms.id)!.rounds).toBe(0);
    // suggested (the judge reads it), never folded; and not among the sure pairs
    expect(q.match({ title: "Fill the Acme Accelerator late application form as the company on his laptop" }).map((c) => c.ticket.id)).toContain(ms.id);
    expect(q.summary().possibleSameTopic).toEqual([["one-offs/E907-S20", "one-offs/E907-S21"]]);
  });
  it("fold(): alias, a new round, urgency up, its row kept closed and read as the other; 404 unknown, 400 same or TEST", () => {
    const { q, at } = q0();
    const a = q.file({ repo: "one-offs", code: "E907-S20", title: "Phones in Milan", urgent: false });
    q.file({ repo: "house_decision", code: "E907-S21", title: "URGENT: more phone options", urgent: true, words: "none is good enough" });
    q.file({ repo: "one-offs", code: "T990-C1", title: "TEST", urgent: true, test: true });
    at(1);
    const r = q.fold("house_decision/E907-S21", a.id, "desk");
    expect(r.ok && r.ticket).toMatchObject({ id: a.id, rounds: 1, urgency: "urgent", also: ["house_decision/E907-S21"] });
    expect(r.ok && r.ticket.comments.at(-1)?.text).toMatch(/^New ask on this topic: E907-S21 URGENT: more phone options His words: "none is good enough" \(folded by desk\)$/);
    expect(q.resolve("house_decision/E907-S21")).toBe(a.id);
    expect(q.get("house_decision/E907-S21")!.id).toBe(a.id);
    expect(q.events("house_decision/E907-S21").at(-1)).toMatchObject({ to: "closed", why: `folded into ${a.id} by desk` });
    expect(q.list({ open: true }).map((t) => t.id)).toEqual([a.id]);
    // filing the folded row again changes nothing; observing it moves the ticket it went into
    expect(q.file({ repo: "house_decision", code: "E907-S21", title: "x", urgent: true }).id).toBe(a.id);
    expect(q.fold("one-offs/NOPE", a.id, "x")).toMatchObject({ ok: false, status: 404 });
    expect(q.fold("house_decision/E907-S21", a.id, "x")).toMatchObject({ ok: false, status: 400 });
    expect(q.fold("one-offs/T990-C1", a.id, "x")).toMatchObject({ ok: false, status: 400 });
  });
});

describe("the match and fold routes, and his words on a ticket (E948-S294)", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true });
  });
  it("GET match lists candidates; POST fold merges on a judge's word; POST comments takes his: true from a run only", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "console-ticket-match-"));
    roots.push(root);
    const db = openDb(path.join(root, "c.db"));
    const read: ReadConfig = { reposRoot: root, seatsFile: path.join(root, "seats.json"), listThreads: async () => [], spines: async () => { throw new Error("none"); } };
    const app = createApp(db, { read, browser: { browserUrl: "http://127.0.0.1:9" }, readModel: { mode: "in-process", tickMs: 0, drift: { everyMs: 3600_000, firstAfterMs: 3600_000, confirmAfterMs: 0, alert: true } } });
    const q = createTicketQueue(db);
    q.file({ repo: "one-offs", code: "E907-S20", title: "URGENT: light laptops with a long battery", urgent: true });
    q.file({ repo: "one-offs", code: "E907-S21", title: "three light laptops, long battery, today", urgent: false });
    const m = (await (await app.request(`/api/tickets/queue/match?title=${encodeURIComponent("light laptops long battery")}`)).json()) as { candidates: { ticket: { id: string }; score: number; why: string }[] };
    expect(m.candidates.map((c) => c.ticket.id)).toEqual(["one-offs/E907-S20", "one-offs/E907-S21"]);
    expect(((await (await app.request("/api/tickets/queue/match?title=a+camper+van")).json()) as { candidates: unknown[] }).candidates).toEqual([]);
    expect((await app.request("/api/tickets/queue/match")).status).toBe(400);
    const json = (p: string, b: unknown, run?: string) => app.request(p, { method: "POST", headers: { "content-type": "application/json", ...(run ? { "x-console-run": run } : {}) }, body: JSON.stringify(b) });
    expect((await json("/api/tickets/queue/one-offs/E907-S21/fold", { by: "desk" })).status).toBe(400);
    expect((await json("/api/tickets/queue/one-offs/NOPE/fold", { into: "one-offs/E907-S20" })).status).toBe(404);
    expect((await json("/api/tickets/queue/one-offs/E907-S21/fold", { into: "one-offs/E907-S21" })).status).toBe(400);
    const f = await json("/api/tickets/queue/one-offs/E907-S21/fold", { into: "one-offs/E907-S20", by: "desk" });
    expect(f.status).toBe(200);
    expect(((await f.json()) as { ticket: QueueTicket }).ticket).toMatchObject({ id: "one-offs/E907-S20", rounds: 1, also: ["one-offs/E907-S21"] });
    const post = (b: unknown, run?: string) => json("/api/tickets/queue/one-offs/E907-S20/comments", b, run);
    expect((await post({ his: true, text: "the battery matters most" })).status).toBe(403);
    const ok = await post({ his: true, by: "desk", text: "the battery matters most" }, "run_desk1");
    expect(ok.status).toBe(201);
    expect(((await ok.json()) as { ticket: QueueTicket }).ticket.comments.at(-1)).toMatchObject({ by: ownerName(), text: "the battery matters most" });
    const plain = await post({ by: "desk", text: "a note" }, "run_desk1");
    expect(((await plain.json()) as { ticket: QueueTicket }).ticket.comments.at(-1)).toMatchObject({ by: "desk" });
    db.close();
  });
});

/**
 * E948-S309 (the owner, 8 Dec, with a screenshot: his Honor upgrade round showed in Urgent as "Alternatives to the POCO X8
 * Pro Max"): a later round is named by his newest request on the ticket, for every ticket; the row's own title wins once
 * it is rewritten for the round. E907-S27's shape: the first round's title, then his Honor words 8 Dec 17:46Z.
 */
describe("a round is named by his newest request on the ticket (E948-S309)", () => {
  const FILED = Date.parse("2026-12-07T19:02:00Z");
  const M = 60_000;
  const HONOR = "I bought the Honor Magic 8 Lite which seems to have a great battery but a really shitty processor ... Maybe I should spend a hundred euro more";
  function honorRound() {
    const db = openDb(":memory:");
    let now = FILED;
    const q = createTicketQueue(db, { now: () => new Date(now) });
    const set = (t: number) => (now = t);
    const title = "URGENT: alternatives to the POCO X8 Pro Max and OnePlus 15 he can actually get in Italy now";
    const k = q.file({ repo: "one-offs", code: "E907-S27", title, urgent: true, filedAt: "2026-12-07T19:02:00Z" }).id;
    set(FILED + 5 * M);
    q.observe(k, { state: "working" });
    set(FILED + 13 * M);
    q.observe(k, { state: "in_inbox", cardId: "rv_1" });
    set(Date.parse("2026-12-08T17:46:52Z"));
    q.comment(k, { by: ownerName(), text: HONOR });
    q.comment(k, { by: "review gate", text: "Reached you before its check passed" });
    set(Date.parse("2026-12-08T17:47:14Z"));
    q.comment(k, { by: ownerName(), text: "unieuro i meant" });
    set(Date.parse("2026-12-08T17:47:30Z"));
    q.observe(k, { state: "working", owner: "run_cccccccc" });
    return { db, q, k, set, title };
  }

  it("the round keeps his words that started it, is named once, and Urgent's grey line shows that name", async () => {
    const { q, k } = honorRound();
    expect(q.get(k)!.roundName).toBeUndefined(); // not named yet: the first title still shows
    expect(urgentFromQueue([q.get(k)!], { now: Date.parse("2026-12-08T17:48:00Z") })[0].name).toBe("Alternatives to the POCO X8 Pro Max and OnePlus 15 he can actually get in Italy now");
    const asked: { title: string; words: string }[] = [];
    const named = await nameRounds(q, async (x) => (asked.push(x), "getting a new phone, upgrade from the Honor."));
    expect(named).toBe(1);
    expect(asked[0].words).toBe(`${HONOR}\nunieuro i meant`); // his words only, oldest first, never the gate's line
    expect(q.get(k)!.roundName).toBe("Getting a new phone, upgrade from the Honor");
    expect(urgentFromQueue([q.get(k)!], { now: Date.parse("2026-12-08T17:48:00Z") })[0].name).toBe("Getting a new phone, upgrade from the Honor");
    expect(await nameRounds(q, async () => "again")).toBe(0); // named once
  });

  it("a row retitled for the round names it itself", async () => {
    const { q, k } = honorRound();
    await nameRounds(q, async () => "Getting a new phone, upgrade from the Honor");
    const t = q.observe(k, { state: "working", title: "URGENT: getting a new phone, upgrade from the Honor: trade it at Unieuro" })!;
    expect(t.roundName).toBeUndefined();
    expect(urgentFromQueue([t], { now: Date.parse("2026-12-08T17:48:00Z") })[0].name).toBe("Getting a new phone, upgrade from the Honor");
  });

  it("a first round, or a reopen with no word of his, keeps the row's own name", async () => {
    const db = openDb(":memory:");
    let now = FILED;
    const q = createTicketQueue(db, { now: () => new Date(now) });
    const k = q.file({ repo: "one-offs", code: "E907-S40", title: "URGENT: a laptop", urgent: true }).id;
    now += 10 * M;
    q.observe(k, { state: "in_inbox" });
    now += 60 * M;
    q.observe(k, { state: "working" });
    expect(await nameRounds(q, async () => "never")).toBe(0);
    expect(q.get(k)!.roundName).toBeUndefined();
  });

  it("an open ticket already in a later round at the deploy gets its round's words from its comments", () => {
    const { db, q, k } = honorRound();
    db.prepare("UPDATE ticket_queue SET round_words = NULL, round_title = NULL WHERE key = ?").run(k);
    backfillRoundWords(db);
    expect(q.unnamedRounds()).toEqual([{ key: k, title: expect.stringContaining("POCO"), words: `${HONOR}\nunieuro i meant` }]);
  });

  it("a namer that fails leaves the round for the next pass", async () => {
    const { q, k } = honorRound();
    expect(await nameRounds(q, async () => { throw new Error("no key"); })).toBe(0);
    expect(q.unnamedRounds().map((r) => r.key)).toEqual([k]);
    expect(cleanRoundName('  "upgrade from the Honor."  ')).toBe("Upgrade from the Honor");
    // his words 8 Dec ~18:30Z: the general topic first, then his newest request
    expect(roundNameOf("getting a new phone", "Upgrade from the Honor at Unieuro.")).toBe("Getting a new phone: upgrade from the Honor at Unieuro");
    expect(roundNameOf("", "upgrade from the Honor")).toBe("Upgrade from the Honor");
  });
});
