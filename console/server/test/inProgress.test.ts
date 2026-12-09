import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { createStore } from "../src/store.js";
import { createAfterClose } from "../src/review/afterClose.js";
import { inProgressFrom } from "../src/review/urgentInWork.js";
import type { Ticket } from "../src/tickets/ticketIndex.js";
import type { QueueTicket } from "../src/tickets/ticketQueue.js";
import { makeRepo, spineText } from "./reviewFixture.js";

/**
 * E948-S313 (the owner's voice note vn_9d46f507, 8 Dec 23:49Z: "a section in the inbox which shows all the things that are
 * cooking ... if it's a ticket that is marked urgent, then those show in the urgent section, but otherwise, they're in this in
 * progress"). Every ticket in work that is not urgent is one entry of GET /api/in-progress; his comment on one is written
 * on the row's spine and goes into the running worker's thread, like an urgent one.
 */
const NOW = Date.parse("2026-12-08T23:55:00Z");
const q = (p: Partial<QueueTicket>): QueueTicket =>
  ({
    id: "errands/E907-S32",
    repo: "errands",
    code: "E907-S32",
    spine: "docs/spines/root.md",
    title: "One-off: one charger that fast-charges both his laptop and his phone",
    hisWords: "",
    urgency: "normal",
    state: "working",
    stateSince: "2026-12-08T23:00:00.000Z",
    owner: "run_b297c1be-3744-4e26-a570-1dbcaacf975a",
    comments: [],
    updatedAt: "2026-12-08T23:00:00.000Z",
    dueAt: "2026-12-09T03:00:00.000Z",
    attempts: 0,
    filedAt: "2026-12-08T22:50:00.000Z",
    roundAt: "2026-12-08T22:50:00.000Z",
    requestIds: [],
    test: false,
    topic: "",
    rounds: 0,
    also: [],
    ...p,
  }) as QueueTicket;
const t = (p: Partial<Ticket>): Ticket =>
  ({
    repo: "notes",
    id: "E907-S12",
    world: "home",
    epic: "EPIC-907",
    spine: "docs/spines/epic-907.md",
    title: "Remove the 17 test logins on his yes Core: reuses the inbox",
    state: "active",
    status: "active",
    owner: "run_169e1e84-a6eb-484d-bd64-16273753fa5e — claimed 2026-12-09T01:50Z",
    dispatched: null,
    lease_until: "2026-12-09T01:50Z",
    kr: null,
    his_words: null,
    made: "2026-12-08",
    last_moved: null,
    link: null,
    next: null,
    why: null,
    ...p,
  }) as Ticket;

describe("every ticket in work that is not urgent (E948-S313)", () => {
  it("lists the queue's open normal tickets and every row a worker holds a live claim on, never an urgent one", () => {
    const rows = inProgressFrom(
      [q({}), q({ id: "errands/E907-S27", code: "E907-S27", urgency: "urgent" }), q({ id: "notes/E907-S1", repo: "notes", code: "E907-S1", state: "in_inbox" }), q({ id: "notes/E907-S2", repo: "notes", code: "E907-S2", state: "snoozed" })],
      [
        t({}),
        // its lease ran out: no worker holds it now
        t({ id: "E907-S20", lease_until: "2026-12-08T20:00Z" }),
        // URGENT-labelled: Urgent's, never here
        t({ id: "E907-S21", title: "URGENT: a phone today" }),
        // the queue's urgent ticket, also claimed: stays in Urgent
        t({ repo: "errands", id: "E907-S27", title: "Alternatives to the POCO" }),
        // in his inbox already (the queue says so): not here
        t({ id: "E907-S1" }),
        // active with no run: not in work
        t({ id: "E907-S22", owner: "Ticket worker", lease_until: null }),
      ],
      { now: NOW, world: "home" },
    );
    expect(rows.map((r) => `${r.repo}/${r.code}`)).toEqual(["errands/E907-S32", "notes/E907-S12"]);
    expect(rows[0]).toMatchObject({ name: "One charger that fast-charges both his laptop and his phone", stage: "in work", worker: "run_b297c1be-3744-4e26-a570-1dbcaacf975a", askedAt: "2026-12-08T22:50:00.000Z", spine: "docs/spines/root.md" });
    expect(rows[0].late).toBeUndefined();
    expect(rows[1]).toMatchObject({ name: "Remove the 17 test logins on his yes", worker: "run_169e1e84-a6eb-484d-bd64-16273753fa5e", spine: "docs/spines/epic-907.md", askedAt: "2026-12-08" });
  });

  it("a ticket held by a persona, no run, names the persona", () => {
    const [r] = inProgressFrom([q({ owner: "Desk lead" })], [], { now: NOW });
    expect(r.worker).toBeUndefined();
    expect(r.who).toBe("Desk lead");
  });

  it("leaves out other worlds and TEST tickets unless asked", () => {
    expect(inProgressFrom([], [t({ world: "other" })], { now: NOW, world: "home" })).toEqual([]);
    expect(inProgressFrom([q({ test: true })], [], { now: NOW })).toEqual([]);
    expect(inProgressFrom([q({ test: true })], [], { now: NOW, test: true })).toHaveLength(1);
  });
});

const SPINE = "docs/spines/root.md";
const DECISIONS = ["## Decisions", "", "| Date | Outcome | Decision | Summary | Evidence | Revisit |", "|---|---|---|---|---|---|", ""].join("\n");
const done: (() => void)[] = [];
afterEach(() => {
  for (const f of done.splice(0).reverse()) f();
});
function world(steer?: (repo: string, code: string, text: string) => Promise<string | undefined>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "console-in-progress-"));
  done.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  makeRepo(dir, "home_repo", { [SPINE]: spineText("EPIC-900", "home_repo", [{ id: "E907-S9", title: "A charger for both", status: "active", evidence: "none" }]) + "\n" + DECISIONS });
  const db = openDb(path.join(dir, "console.db"));
  const store = createStore(db);
  store.createMilestone({ title: "home_repo", repo: "home_repo", path: SPINE, owner: "Sam", paused: false });
  const abs = path.join(dir, "home_repo", SPINE);
  const writer = {
    edit: async (x: { edit: (text: string, date: string) => { text: string } | { skip: string } | undefined }) => {
      const r = x.edit(fs.readFileSync(abs, "utf8"), "2026-12-08");
      if (!r || "skip" in r) return { status: "skipped" as const, reason: "skip" };
      fs.writeFileSync(abs, r.text);
      return { status: "written" as const, sha: "abc1234" };
    },
  };
  const a = createAfterClose({ store, reposRoot: dir, writer: writer as never, who: () => "Sam", ...(steer ? { steerWorker: steer } : {}) });
  return { a, spine: () => fs.readFileSync(abs, "utf8") };
}
const body = { kind: "review", repo: "home_repo", path: SPINE, ref: "E907-S9", title: "A charger for both", text: "USB-C only please", stage: "in_progress" };

describe("his comment from In progress (E948-S313)", () => {
  it("goes into the running worker's thread and onto the spine", async () => {
    const sent: string[][] = [];
    const w = world(async (repo, code, text) => (sent.push([repo, code, text]), "run_b297c1be"));
    const r = await w.a.comment(body);
    expect(r).toMatchObject({ steered: "run_b297c1be", sha: "abc1234" });
    expect(sent[0].slice(0, 2)).toEqual(["home_repo", "E907-S9"]);
    expect(sent[0][2]).toContain("In progress section");
    expect(sent[0][2]).toContain("USB-C only please");
    expect(w.spine()).toMatch(/\| comment \| Sam's note on row E907-S9 while it is in work \(his In progress section\): "USB-C only please" \|/);
  });

  it("no worker running: the spine line stays and the owner is woken instead", async () => {
    const w = world(async () => undefined);
    const r = await w.a.comment(body);
    expect(r).not.toHaveProperty("steered");
    expect(r).toHaveProperty("wakeError");
    expect(w.spine()).toContain("USB-C only please");
  });
});
