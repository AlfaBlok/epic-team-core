import Database from "better-sqlite3";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDb } from "../src/db.js";
import { createSpineWriter } from "../src/inbox/spineWrite.js";
import type { ReadConfig } from "../src/routes/read.js";
import type { Ticket } from "../src/tickets/ticketIndex.js";
import { bootstrapFromFile, createTicketFileSaver, movedMark, ROW_CODE_IN, TICKET_FILE_REL, writeTicketFile, type TicketFileCommit } from "../src/tickets/ticketFile.js";
import { createTicketQueue, type QueueTicket } from "../src/tickets/ticketQueue.js";
import { createTicketWatch, type CardSeen } from "../src/tickets/ticketWatch.js";

/**
 * E948-S294 iteration 4 (the owner, vn_7ece2820: "Maybe in the epic you just write the ID of the ticket, and then in the
 * database you have all the full detail ... so long as the database itself lives in the repo as a SQLite ... we can
 * re-bootstrap this"; vn_a58b7ba9: "Every minute seems super heavy"): the ticket's whole row on its record, the table
 * saved as a SQLite file in the home repo (and read back into a fresh console), and a watcher whose quiet minute is free.
 */
const T0 = Date.parse("2026-12-07T20:00:00Z");
const K = "one-offs/OX-S1";
const tk = (p: Partial<Ticket> = {}): Ticket => ({
  repo: "one-offs",
  id: "OX-S1",
  world: null,
  epic: null,
  spine: "docs/spines/root.md",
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

function rig(o: { quiet?: boolean; start?: number; fullEveryMs?: number } = {}) {
  const db = openDb(":memory:");
  let now = o.start ?? T0;
  const clock = () => new Date(now);
  const queue = createTicketQueue(db, { now: clock });
  const s = {
    tickets: [tk()] as Ticket[],
    cards: new Map<string, CardSeen>(),
    run: undefined as { id: string; alive: boolean } | undefined,
    cells: { Issue: "OX-S1", Title: "three light laptops", Status: "ready", "Next Action": "find three" } as Record<string, string>,
    version: "v1",
    runs: "r1",
    reads: { tickets: 0, cards: 0 },
    throwOn: "" as "" | "version" | "runs",
  };
  const watch = createTicketWatch({
    queue,
    tickets: () => (s.reads.tickets++, s.tickets),
    cards: async () => (s.reads.cards++, s.cards),
    runOf: () => s.run,
    queueRow: async () => undefined,
    refresh: async () => undefined,
    wake: async () => undefined,
    now: clock,
    detailOf: (t) => (t.id === "OX-S1" ? { ...s.cells } : undefined),
    ...(o.quiet
      ? {
          quiet: {
            indexVersion: () => {
              if (s.throwOn === "version") throw new Error("index gone");
              return s.version;
            },
            runsMark: () => {
              if (s.throwOn === "runs") throw new Error("db busy");
              return s.runs;
            },
            ...(o.fullEveryMs ? { fullEveryMs: o.fullEveryMs } : {}),
          },
        }
      : {}),
  });
  return { db, queue, watch, s, at: (min: number) => (now = (o.start ?? T0) + min * 60_000) };
}
const detailAt = (db: Database.Database, key = K) => (db.prepare("SELECT detail, detail_at FROM ticket_queue WHERE key = ?").get(key) as { detail: string; detail_at: string | null });

describe("full detail on each ticket record", () => {
  it("a full pass writes the row's cells once, not again while unchanged, and again when a cell changes", async () => {
    const r = rig();
    const a = await r.watch.tick();
    expect(a.detailed).toBe(1);
    expect(r.queue.detailOf(K)).toEqual({ detail: r.s.cells, detailAt: "2026-12-07T20:00:00.000Z" });
    r.at(1);
    const b = await r.watch.tick();
    expect(b.detailed).toBe(0);
    expect(detailAt(r.db).detail_at).toBe("2026-12-07T20:00:00.000Z");
    r.s.cells = { ...r.s.cells, Status: "in progress", "Latest Evidence": "two found" };
    r.at(2);
    const c = await r.watch.tick();
    expect(c.detailed).toBe(1);
    expect(r.queue.detailOf(K)).toEqual({ detail: { Issue: "OX-S1", Title: "three light laptops", Status: "in progress", "Next Action": "find three", "Latest Evidence": "two found" }, detailAt: "2026-12-07T20:02:00.000Z" });
    // the list stays small: no detail on a listed ticket
    expect(Object.keys(r.queue.list()[0]!)).not.toContain("detail");
  });

  it("GET /api/tickets/queue/:repo/:code carries the detail, the list route does not, and the list names the repo file", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "console-ticket-record-"));
    try {
      const db = openDb(path.join(root, "c.db"));
      const read: ReadConfig = { reposRoot: root, seatsFile: path.join(root, "seats.json"), listThreads: async () => [], spines: async () => { throw new Error("none"); } };
      const app = createApp(db, { read, browser: { browserUrl: "http://127.0.0.1:9" }, readModel: { mode: "in-process", tickMs: 0, drift: { everyMs: 3600_000, firstAfterMs: 3600_000, confirmAfterMs: 0, alert: true } } });
      const q = createTicketQueue(db);
      q.file({ repo: "one-offs", code: "E907-S11", spine: "docs/spines/root.md", title: "phones", urgent: false });
      q.setDetail("one-offs/E907-S11", { Issue: "E907-S11", Status: "ready" });
      const one = (await (await app.request("/api/tickets/queue/one-offs/E907-S11")).json()) as { ticket: QueueTicket & { detail: Record<string, string>; detailAt?: string } };
      expect(one.ticket.detail).toEqual({ Issue: "E907-S11", Status: "ready" });
      expect(one.ticket.detailAt).toBeTruthy();
      const list = (await (await app.request("/api/tickets/queue")).json()) as { rows: Record<string, unknown>[]; repoFile: Record<string, unknown> };
      expect(list.rows[0]).not.toHaveProperty("detail");
      // off in tests: the saver never writes, and says so
      expect(list.repoFile).toMatchObject({ path: TICKET_FILE_REL, savedAt: null, records: null, commit: null, everyMin: 15, stateEveryMin: 1, enabled: false, pendingMoves: false });
      db.close();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

/** a queue with three tickets (one TEST), comments, an urgent one with tries, and a detail. */
function seeded(start = T0) {
  const db = openDb(":memory:");
  let now = start;
  const queue = createTicketQueue(db, { now: () => new Date(now) });
  queue.file({ repo: "one-offs", code: "OX-S1", spine: "docs/spines/root.md", title: "three light laptops", urgent: true, words: "find me three" });
  queue.file({ repo: "one-offs", code: "OX-S2", spine: "docs/spines/root.md", title: "a quiet desk lamp", urgent: false });
  queue.file({ repo: "one-offs", code: "T901-S1", title: "TEST canary", urgent: true, test: true });
  queue.comment(K, { by: "card_qc", text: "its screenshot is missing" });
  now += 2 * 60_000;
  queue.retry(K, new Date(now)); // a missed deadline: one try used
  queue.setDetail(K, { Issue: "OX-S1", Status: "ready" });
  return { db, queue, tick: (min: number) => (now += min * 60_000), now: () => new Date(now) };
}
const tmpDirs: string[] = [];
const tmp = (p: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), p));
  tmpDirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("the ticket table saved as a SQLite file in the home repo", () => {
  it("writes a valid rollback-journal file with the three tables and the work log, non-test rows only, and no journal left", () => {
    const { db } = seeded();
    const dir = tmp("console-ticket-file-");
    const abs = path.join(dir, TICKET_FILE_REL);
    const saved = writeTicketFile(db, abs, new Date("2026-12-07T21:00:00Z"));
    expect(saved).toMatchObject({ records: 2, open: 2, savedAt: "2026-12-07T21:00:00.000Z" });
    expect(fs.readdirSync(path.dirname(abs))).toEqual(["tickets.db"]);
    const f = new Database(abs, { readonly: true });
    try {
      expect(f.pragma("journal_mode", { simple: true })).toBe("delete");
      const tables = (f.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map((t) => t.name);
      expect(tables).toEqual(["librarian_ruling", "librarian_ticket", "meta", "ticket_queue", "ticket_queue_events", "work_continuation", "work_log"]);
      expect((f.prepare("SELECT key FROM ticket_queue").all() as { key: string }[]).map((r) => r.key)).toEqual(["one-offs/OX-S1", "one-offs/OX-S2"]);
      expect(f.prepare("SELECT COUNT(*) n FROM ticket_queue_events WHERE key LIKE '%T901%'").get()).toEqual({ n: 0 });
      // every column of the console's table, the detail among them
      const cols = (f.prepare("PRAGMA table_info(ticket_queue)").all() as { name: string }[]).map((c) => c.name);
      const mine = (db.prepare("PRAGMA table_info(ticket_queue)").all() as { name: string }[]).map((c) => c.name);
      expect(cols).toEqual(mine);
      expect(cols).toContain("detail");
      const meta = Object.fromEntries((f.prepare("SELECT key, value FROM meta").all() as { key: string; value: string }[]).map((m) => [m.key, m.value]));
      expect(meta).toEqual({ schema: "1", saved_at: "2026-12-07T21:00:00.000Z", records: "2", open: "2", source: "console" });
      // the file's fingerprint is the table's: nothing moved since
      expect(movedMark(f)).toBe(movedMark(db));
    } finally {
      f.close();
    }
  });

  it("saves only when a row moved, at most once a gap, and commits that one path with a message naming no row", async () => {
    const s = seeded();
    const dir = tmp("console-ticket-file-");
    const calls: TicketFileCommit[] = [];
    const saver = createTicketFileSaver({
      db: s.db,
      enabled: true,
      current: () => path.join(dir, TICKET_FILE_REL),
      commit: async (c) => {
        calls.push(c);
        c.write(dir);
        return { ok: true, sha: `abc${calls.length}` };
      },
      minGapMs: 15 * 60_000,
      now: s.now,
      log: () => undefined,
    });
    expect(saver.status()).toMatchObject({ savedAt: null, pendingMoves: true, enabled: true, everyMin: 15 });
    const first = await saver.maybeSave();
    expect(first).toMatchObject({ saved: true, records: 2, open: 2, moved: 2, sha: "abc1" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.rel).toBe(TICKET_FILE_REL);
    expect(calls[0]!.msg).toBe("Ticket table saved: 2 moved, 2 open (console)");
    expect(ROW_CODE_IN.test(`${calls[0]!.msg}\n${calls[0]!.body}`)).toBe(false);
    expect(saver.status()).toMatchObject({ savedAt: "2026-12-07T20:02:00.000Z", records: 2, commit: "abc1", pendingMoves: false });
    // nothing moved: no write, no commit, even past the gap
    s.tick(20);
    expect(await saver.maybeSave()).toEqual({ saved: false, why: "nothing moved" });
    // a row moved, past the gap: it saves (one moved)
    s.queue.comment("one-offs/OX-S2", { by: "worker", text: "two lamps found" });
    expect(saver.status().pendingMoves).toBe(true);
    expect(await saver.maybeSave()).toMatchObject({ saved: true, moved: 1 });
    // a second move inside the next gap waits for it
    s.tick(5);
    s.queue.comment("one-offs/OX-S2", { by: "worker", text: "three lamps found" });
    expect(await saver.maybeSave()).toEqual({ saved: false, why: "only quiet moves, inside the gap" });
    expect(calls).toHaveLength(2);
    s.tick(10);
    expect(await saver.maybeSave()).toMatchObject({ saved: true, moved: 1 });
    expect(calls).toHaveLength(3);
  });

  it("a state change (a worker done) is saved at the next minute's tick, not after 15 minutes (vn_1e93629b)", async () => {
    const s = seeded();
    const dir = tmp("console-ticket-state-");
    let n = 0;
    const saver = createTicketFileSaver({ db: s.db, enabled: true, current: () => path.join(dir, TICKET_FILE_REL), commit: async (c) => (n++, c.write(dir), { ok: true }), minGapMs: 15 * 60_000, stateGapMs: 60_000, now: s.now, log: () => undefined });
    expect(await saver.maybeSave()).toMatchObject({ saved: true });
    // the worker finishes: its card reaches his inbox
    s.tick(1);
    s.queue.observe("one-offs/OX-S2", { state: "in_inbox", why: "card in review" });
    expect(saver.status()).toMatchObject({ pendingStateMoves: 1, stateEveryMin: 1 });
    expect(await saver.maybeSave()).toMatchObject({ saved: true, moved: 1 });
    expect(n).toBe(2);
    // two in the same minute: one commit at the next tick
    s.queue.observe("one-offs/OX-S2", { state: "closed", why: "he closed it" });
    expect(await saver.maybeSave()).toEqual({ saved: false, why: "inside the gap" });
    s.tick(1);
    expect(await saver.maybeSave()).toMatchObject({ saved: true });
    expect(n).toBe(3);
    expect(saver.status()).toMatchObject({ pendingStateMoves: 0, pendingMoves: false });
  });

  it("one writer, never blind: a file changed by anyone else is merged first, so the save adds only the console's delta", async () => {
    const s = seeded();
    const dir = tmp("console-ticket-foreign-");
    const abs = path.join(dir, TICKET_FILE_REL);
    const lines: string[] = [];
    const saver = createTicketFileSaver({ db: s.db, enabled: true, current: () => abs, commit: async (c) => (c.write(dir), { ok: true }), stateGapMs: 60_000, now: s.now, log: (m) => lines.push(m) });
    expect(await saver.maybeSave()).toMatchObject({ saved: true, records: 2 });
    // someone else adds a ticket to the file in the repo while the console works
    const other = openDb(":memory:");
    const q2 = createTicketQueue(other, { now: s.now });
    q2.file({ repo: "one-offs", code: "OX-S1", spine: "docs/spines/root.md", title: "three light laptops", urgent: true });
    q2.file({ repo: "one-offs", code: "OX-S2", spine: "docs/spines/root.md", title: "a quiet desk lamp", urgent: false });
    q2.file({ repo: "one-offs", code: "OX-S3", spine: "docs/spines/root.md", title: "a standing desk", urgent: false });
    writeTicketFile(other, abs, s.now());
    // and the console moves its own ticket
    s.tick(1);
    s.queue.observe(K, { state: "working", why: "a worker started" });
    expect(await saver.maybeSave()).toMatchObject({ saved: true, records: 3 });
    expect(lines.some((l) => l.includes("changed outside the console") && l.includes("1 missing tickets merged"))).toBe(true);
    expect(saver.status().lastForeign).toMatchObject({ merged: 1 });
    const f = new Database(abs, { readonly: true });
    const states = Object.fromEntries((f.prepare("SELECT key, state FROM ticket_queue ORDER BY key").all() as { key: string; state: string }[]).map((r) => [r.key, r.state]));
    f.close();
    // the console's own ticket keeps the console's state (its live record), the other one's ticket is kept
    expect(states).toMatchObject({ [K]: "working", "one-offs/OX-S3": "received" });
  });

  it("a failed commit is tried again after 5 minutes, not every minute", async () => {
    const s = seeded();
    let t = Date.parse("2026-12-07T21:00:00Z");
    let n = 0;
    const lines: string[] = [];
    const saver = createTicketFileSaver({ db: s.db, enabled: true, commit: async () => (n++, { ok: false, reason: "push refused" }), minGapMs: 15 * 60_000, now: () => new Date(t), log: (m) => lines.push(m) });
    expect(await saver.maybeSave()).toEqual({ saved: false, why: "push refused" });
    t += 60_000;
    expect(await saver.maybeSave()).toEqual({ saved: false, why: "inside the gap" });
    expect(n).toBe(1);
    expect(saver.status()).toMatchObject({ savedAt: null, lastError: "push refused", pendingMoves: true });
    expect(lines).toEqual([expect.stringContaining("save to data/tickets/tickets.db failed (push refused)")]);
    t += 4 * 60_000;
    expect(await saver.maybeSave()).toEqual({ saved: false, why: "push refused" });
    expect(n).toBe(2);
  });

  it("off: never writes", async () => {
    const s = seeded();
    let n = 0;
    const saver = createTicketFileSaver({ db: s.db, enabled: false, commit: async () => (n++, { ok: true }) });
    expect(await saver.maybeSave()).toEqual({ saved: false, why: "off" });
    expect(n).toBe(0);
    expect(saver.status()).toMatchObject({ enabled: false, pendingMoves: false });
  });

  it("through the console's spine writer: one commit of that one path, hooks skipped, pushed, the checkout left clean", async () => {
    const root = tmp("console-ticket-git-");
    const ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
    const git = (cwd: string, args: string[]) => execFileSync("git", args, { cwd, env: ENV, encoding: "utf8" }).trim();
    const origin = path.join(root, "origin.git");
    const repo = path.join(root, "home");
    git(root, ["init", "-q", "--bare", "-b", "main", origin]);
    git(root, ["clone", "-q", origin, repo]);
    git(repo, ["config", "user.email", "t@t"]);
    git(repo, ["config", "user.name", "t"]);
    git(repo, ["checkout", "-q", "-b", "main"]);
    fs.mkdirSync(path.join(repo, "docs", "spines"), { recursive: true });
    fs.writeFileSync(path.join(repo, "docs", "spines", "root.md"), "# Root\n\nIntegration policy: main-direct\n");
    // a pre-commit hook that refuses everything: the save must not run it
    fs.writeFileSync(path.join(repo, ".git", "hooks", "pre-commit"), "#!/bin/sh\necho refused >&2\nexit 1\n", { mode: 0o755 });
    git(repo, ["add", "docs/spines/root.md"]);
    git(repo, ["commit", "-q", "--no-verify", "-m", "seed"]);
    git(repo, ["push", "-q", "origin", "main"]);
    const writer = createSpineWriter({ log: () => undefined });
    const s = seeded();
    const saver = createTicketFileSaver({
      db: s.db,
      enabled: true,
      current: () => path.join(repo, TICKET_FILE_REL),
      commit: async (c) => {
        const w = await writer.scaffold({ repoDir: repo, path: c.rel, label: "ticket table", msg: c.msg, body: c.body, verify: false, scaffold: async (d) => (c.write(d), { ok: true, files: [c.rel] }) });
        return w.status === "written" ? { ok: true, ...(w.sha ? { sha: w.sha } : {}) } : { ok: false, reason: w.reason ?? w.status };
      },
      log: () => undefined,
    });
    const r = await saver.maybeSave();
    expect(r).toMatchObject({ saved: true, records: 2 });
    expect(git(repo, ["status", "--porcelain"])).toBe("");
    expect(git(repo, ["log", "-1", "--name-only", "--format=%s"]).split("\n").filter(Boolean)).toEqual(["Ticket table saved: 2 moved, 2 open (console)", TICKET_FILE_REL]);
    expect(git(repo, ["rev-parse", "HEAD"])).toBe(git(origin, ["rev-parse", "main"]));
    expect(git(repo, ["stash", "list"])).toBe("");
    expect(fs.readdirSync(path.join(repo, "data", "tickets"))).toEqual(["tickets.db"]);
  });
});

describe("bootstrap: a fresh console database plus the repo file gives back every ticket", () => {
  it("imports rows and events with comments, urgency, tries and deadlines", () => {
    const s = seeded();
    const abs = path.join(tmp("console-ticket-boot-"), TICKET_FILE_REL);
    writeTicketFile(s.db, abs);
    const fresh = openDb(":memory:");
    const q2 = createTicketQueue(fresh);
    expect(bootstrapFromFile(fresh, abs)).toBe(2);
    const strip = (t: QueueTicket) => t;
    expect(q2.list().map(strip)).toEqual(s.queue.list().map(strip));
    const one = q2.get(K)!;
    expect(one).toMatchObject({ urgency: "urgent", attempts: 1, comments: [expect.objectContaining({ by: "card_qc", text: "its screenshot is missing" })] });
    expect(one.deadlineAt).toBe(s.queue.get(K)!.deadlineAt);
    expect(q2.events(K)).toEqual(s.queue.events(K));
    expect(q2.detailOf(K)).toEqual(s.queue.detailOf(K));
    expect(movedMark(fresh)).toBe(movedMark(s.db));
  });

  it("never overwrites a table that holds a ticket", () => {
    const s = seeded();
    const abs = path.join(tmp("console-ticket-boot-"), TICKET_FILE_REL);
    writeTicketFile(s.db, abs);
    const other = openDb(":memory:");
    const q2 = createTicketQueue(other);
    q2.file({ repo: "one-offs", code: "OX-S1", title: "something else", urgent: false });
    expect(bootstrapFromFile(other, abs)).toBe(0);
    expect(q2.list().map((t) => [t.id, t.title, t.urgency])).toEqual([["one-offs/OX-S1", "something else", "normal"]]);
    // a TEST row alone does not count as a table holding tickets
    const third = openDb(":memory:");
    createTicketQueue(third).file({ repo: "one-offs", code: "T901-S1", title: "TEST canary", urgent: true, test: true });
    expect(bootstrapFromFile(third, abs)).toBe(2);
    // no file: nothing
    expect(bootstrapFromFile(openDb(":memory:"), path.join(os.tmpdir(), "no-such-dir-e948", "tickets.db"))).toBe(0);
  });
});

describe("a light watcher: a quiet minute reads only the cheap signals", () => {
  /** a quiet rig after its first full pass and one more that moved nothing (a filed ticket's first pass moves nothing). */
  async function settled(fullEveryMs?: number) {
    const r = rig({ quiet: true, ...(fullEveryMs ? { fullEveryMs } : {}) });
    r.s.tickets = [tk({ title: "a quiet desk lamp (request vn_28d7b08a)", his_words: ["a lamp please"] })]; // normal: no every-minute urgent check
    const first = await r.watch.tick();
    expect(first.why).toBe("first tick");
    return r;
  }
  it("skips when no signal moved, and counts it", async () => {
    const r = await settled();
    const reads = { ...r.s.reads };
    r.at(1);
    const t = await r.watch.tick();
    expect(t.skippedSince).toBe(1);
    expect(r.s.reads).toEqual(reads);
    r.at(2);
    await r.watch.tick();
    const c = r.watch.cost();
    expect(c).toMatchObject({ ticks: 3, fullPasses: 1, skipped: 2, llmCalls: 0 });
    expect(c.avgPhasesMs).toEqual({ ticketsMs: expect.any(Number), cardsMs: expect.any(Number), reconcileMs: expect.any(Number), deadlinesMs: expect.any(Number) });
    expect(r.watch.last()).toMatchObject({ why: "first tick", skippedSince: 2 });
  });
  it("(a) a ticket row changed", async () => {
    const r = await settled();
    r.s.version = "v2";
    r.at(1);
    expect((await r.watch.tick()).why).toBe("a ticket row changed");
  });
  it("(b) a worker run started or ended", async () => {
    const r = await settled();
    r.s.runs = "r2";
    r.at(1);
    expect((await r.watch.tick()).why).toBe("a worker run started or ended");
  });
  it("(c) a deadline passed since the last full pass", async () => {
    const r = await settled(60 * 60_000);
    // a normal ticket's received deadline is 10 min after filing
    r.at(9);
    expect((await r.watch.tick()).skippedSince).toBe(1);
    r.at(10.5);
    const t = await r.watch.tick();
    expect(t.why).toBe("a deadline, snooze or lease passed");
    expect(t.retried).toBe(1);
  });
  it("(d) an open urgent ticket is never skipped", async () => {
    const r = rig({ quiet: true });
    await r.watch.tick(); // the default ticket is urgent (its row says so)
    expect(r.queue.get(K)?.urgency).toBe("urgent");
    for (let m = 0.25; m < 1; m += 0.25) {
      r.at(m);
      expect((await r.watch.tick()).why).toBe("an open urgent ticket");
    }
  });
  it("(e) five minutes since the last full pass", async () => {
    const r = await settled();
    r.at(4);
    expect((await r.watch.tick()).skippedSince).toBe(1);
    r.at(5);
    expect((await r.watch.tick()).why).toBe("five minutes since the last full pass");
  });
  it("(f) the last pass moved, retried or had errors", async () => {
    const r = await settled();
    r.s.version = "v2";
    r.s.tickets = [tk({ title: "a quiet desk lamp (request vn_28d7b08a)", his_words: ["a lamp please"], state: "review", status: "review" })];
    r.at(1);
    const moved = await r.watch.tick();
    expect(moved.moved).toBe(1);
    r.at(2);
    expect((await r.watch.tick()).why).toBe("the last pass moved, retried or failed");
    r.at(3);
    expect((await r.watch.tick()).skippedSince).toBe(1);
  });
  it("(g) the first tick after start, and any signal that cannot be read, do the full pass", async () => {
    const r = rig({ quiet: true });
    r.s.throwOn = "version";
    expect((await r.watch.tick()).why).toBe("index version unreadable");
    r.s.throwOn = "runs";
    r.at(1);
    expect((await r.watch.tick()).why).toBe("runs unreadable");
  });
  it("without the quiet signals every tick is a full pass (as before)", async () => {
    const r = rig();
    await r.watch.tick();
    r.at(1);
    expect((await r.watch.tick()).why).toBe("every tick");
    expect(r.watch.cost()).toMatchObject({ fullPasses: 2, skipped: 0 });
  });
});
