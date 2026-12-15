import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { mountTreeAdd } from "../src/status/add.js";
import type { SpineWriter } from "../src/inbox/spineWrite.js";
import { goalOf, isCanaryRow, isTestRow, queueAssignment, queueBrief, queueNow, queuedLine } from "../src/review/queueNow.js";
import type { WorkerLaunchInput } from "../src/cycle/workerLaunch.js";
import { homeRepo } from "../src/identity.js";

/**
 * His words on the second round on the card: "I don't understand this question. If I ask for something, it should be
 * queued right away. Don't know what the 30min is about?" A ready row of his gets its worker queued the moment it is
 * written, in any world, whatever its Delivery Manager's state; the manager wake is only the fallback.
 */

const personas = [
  { id: "pe_dm", name: "Delivery Manager" },
  { id: "pe_ing", name: "Ingestion manager" },
];
const store = (o: { assignments: { id: string; milestoneId: string; personaId: string; enabled: boolean }[]; milestones?: { id: string; repo: string; path: string; paused?: boolean }[] }) =>
  ({
    listPersonas: () => personas,
    listAssignments: (q: { milestoneId?: string }) => o.assignments.filter((a) => a.milestoneId === q.milestoneId),
    listMilestones: () => o.milestones ?? [],
  }) as never;

describe("queueNow: the row's worker goes into the console's queue at once", () => {
  it("hangs under the goal's Delivery Manager even when he switched it off, never the daily persona beside it", () => {
    const s = store({ assignments: [{ id: "as_ing", milestoneId: "ms_df", personaId: "pe_ing", enabled: true }, { id: "as_dm_off", milestoneId: "ms_df", personaId: "pe_dm", enabled: false }] });
    expect(queueAssignment(s, { id: "ms_df" })).toBe("as_dm_off");
  });

  it("a goal with nobody on it hangs under the home world's Delivery Manager", () => {
    const s = store({
      assignments: [{ id: "as_home", milestoneId: "ms_root", personaId: "pe_dm", enabled: true }],
      milestones: [{ id: "ms_root", repo: `acme/${homeRepo()}`, path: "docs/spines/root.md" }],
    });
    expect(queueAssignment(s, { id: "ms_empty" })).toBe("as_home");
    expect(queueAssignment(s, { id: "" })).toBe("as_home");
    expect(goalOf(s, homeRepo(), "docs/spines/epic-48.md")).toEqual(expect.objectContaining({ id: "ms_root" }));
  });

  it("queues one worker with his words in the brief, keyed by the write so a repeat answers the same run", async () => {
    const calls: { a: string; i: WorkerLaunchInput }[] = [];
    const s = store({ assignments: [{ id: "as_dm", milestoneId: "ms_1", personaId: "pe_dm", enabled: false }] });
    const launch = async (a: string, i: WorkerLaunchInput) => (calls.push({ a, i }), { run: { id: "run_q" }, replayed: false });
    const q = await queueNow({ store: s, launch }, { id: "ms_1" }, { ref: "E907-S3", title: "Which camper van to buy", path: "docs/spines/funnels.md", repo: "acme/funnels", why: "added", words: "find me the camper van", sha: "abc1234def5678" });
    expect(q).toEqual({ runId: "run_q", replayed: false, assignmentId: "as_dm" });
    expect(calls).toHaveLength(1);
    expect(calls[0].i).toMatchObject({ ticket: "E907-S3", clientRequestId: "E907-S3-now-abc1234def56" });
    expect(calls[0].i.brief).toContain('His words: "find me the camper van"');
    expect(calls[0].i.brief).toContain("queued you the moment it was added");
    expect(calls[0].i.brief).toContain("Claim the row first");
  });

  it("a launch refused comes back as an error (the caller falls back to the wake); no cycle = nothing queued", async () => {
    const s = store({ assignments: [{ id: "as_dm", milestoneId: "ms_1", personaId: "pe_dm", enabled: true }] });
    const r = { ref: "E907-S1", title: "x", path: "p.md", repo: "r", why: "relaunched" as const };
    expect(await queueNow({ store: s, launch: async () => Promise.reject(new Error("T3 down")) }, { id: "ms_1" }, r)).toEqual({ error: "T3 down" });
    expect(await queueNow({ store: s }, { id: "ms_1" }, r)).toBeUndefined();
  });

  it("a TEST row gets a brief that only proves the queue and never edits the repo", () => {
    expect(isTestRow({ repo: "acme/test-goal", ref: "E907-S1", title: "x" })).toBe(true);
    expect(isTestRow({ repo: "acme/home", ref: "E948-S900", title: "TEST queue proof" })).toBe(true);
    expect(isTestRow({ repo: "acme/home", ref: "E948-S259", title: "His ask" })).toBe(false);
    const b = queueBrief({ ref: "E948-S900", title: "TEST queue proof", path: "e.md", repo: "acme/home", why: "added" });
    expect(b).toContain("queue proof, nothing to build");
    expect(b).toContain("Never edit the repo");
  });

  it("the urgent canary's TEST row gets a brief that runs its worker part, and only a TEST row can be one", () => {
    const r = { ref: "T907-C3", title: "URGENT: TEST canary 2026-12-07T20:05Z: a made-up urgent request", path: "docs/spines/urgent-canary.md", repo: "acme/test-goal", why: "added" as const };
    expect(isCanaryRow(r)).toBe(true);
    expect(isCanaryRow({ ...r, repo: "acme/home", ref: "E907-S3" })).toBe(false);
    const b = queueBrief(r);
    expect(b).toContain("scripts/urgent_canary.py work T907-C3 --run <child run id>");
    expect(b).not.toContain("nothing to build");
  });

  it("the wake line tells a Delivery Manager to leave a row already queued", () => {
    expect(queuedLine([{ ref: "E907-S3", runId: "run_q" }])).toContain("leave it, never dispatch a second worker");
    expect(queuedLine([])).toBe("");
  });
});

const SPINE = `# EPIC-909: Demo

Spine ID: demo
Integration policy: main-direct

## Current State

Status: active

## Done means

- [ ] E9-1 It ships

## Issue Ledger

| ID | Role | Owner | Title | Status | Blocked By | Branch | PR | Latest Evidence | Last Updated | Next Action |
|---|---|---|---|---|---|---|---|---|---|---|
| E909-S1 | Ticket worker | unassigned | First | done | none | main | main | — | 2026-11-01 | — |

## Decisions

| Date | Outcome | Decision | Summary | Evidence | Revisit |
|---|---|---|---|---|---|
`;

describe("a ready Add of his: queued at once, no manager wake in between", () => {
  const mount = (queue: (m: { id: string }, r: unknown) => Promise<unknown>) => {
    let text = SPINE;
    const wakes: string[] = [];
    const queued: unknown[] = [];
    const spine = {
      edit: async (i: { edit: (t: string, d: string) => { text: string; msg: string; body: string } | { skip: string } }) => {
        const out = i.edit(text, "2026-12-06");
        if ("skip" in out) return { status: "skipped" as const, reason: out.skip };
        text = out.text;
        return { status: "written" as const, sha: "abc1234" };
      },
    } as unknown as SpineWriter;
    const m = { id: "ms_1", title: "Demo", repo: "acme/demo", path: "docs/spines/epic.md", owner: "", paused: false } as never;
    const api = new Hono();
    mountTreeAdd(api, {
      store: { getMilestone: () => m } as never,
      spine,
      locate: async () => ({ repoDir: "/r", rel: "docs/spines/epic.md" }),
      treePaths: async () => new Set(),
      invalidate: () => undefined,
      wake: async (_m, instructions) => (wakes.push(instructions), { runId: "run_dm" }),
      delivery: () => ({ delivered: false, notice: "added, will not be delivered: no Delivery Manager is assigned to Demo" }),
      queue: async (mm, r) => (queued.push({ m: mm.id, ...(r as object) }), (await queue(mm, r)) as never),
      wakeWaitMs: 50,
    });
    // his own Add on the console page (a same-origin browser call) is his ask: ready
    const add = async (body: unknown) => (await api.request("/milestones/ms_1/tree/add", { method: "POST", headers: { "content-type": "application/json", "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify(body) })).json();
    return { add, wakes, queued, text: () => text };
  };

  it("the row's worker is queued in the same request and the Delivery Manager is not woken for it", async () => {
    const t = mount(async () => ({ runId: "run_q", replayed: false, assignmentId: "as_dm" }));
    const r = await t.add({ kind: "row", title: "Camper van shortlist" });
    expect(r).toMatchObject({ id: "E909-S2", ready: true, queued: { row: "E909-S2", runId: "run_q" } });
    expect(t.queued).toEqual([expect.objectContaining({ m: "ms_1", ref: "E909-S2", why: "added", path: "docs/spines/epic.md", repo: "acme/demo", sha: "abc1234" })]);
    expect(t.wakes).toEqual([]);
    // queued is delivered: never "will not be delivered" for a row whose worker is in the queue
    expect(r.notice).toBeUndefined();
    expect(r.delivery).toEqual({ delivered: true });
  });

  it("a Done-means line he adds queues the ready row that builds it", async () => {
    const t = mount(async () => ({ runId: "run_q", replayed: false, assignmentId: "as_dm" }));
    const r = await t.add({ kind: "done_means", title: "Snooze" });
    expect(r).toMatchObject({ rowId: "E909-S2", queued: { row: "E909-S2" } });
  });

  it("queueing failed: the Delivery Manager is woken as before and told to dispatch it now", async () => {
    const t = mount(async () => ({ error: "the worker server is starting" }));
    const r = await t.add({ kind: "row", title: "Camper van shortlist" });
    expect(r.queued).toBeUndefined();
    expect(r).toMatchObject({ wake: { runId: "run_dm" } });
    expect(r.notice).toContain("will not be delivered");
    expect(t.wakes[0]).toContain("could not queue its worker itself (the worker server is starting): dispatch it now");
  });
  it("R2b: an urgent row's brief says it is urgent, when its card is due, and how to say why it is late", () => {
    const now = new Date("2026-12-12T10:00:00Z");
    const b = queueBrief({ ref: "E907-S4", title: "URGENT: the desk chat is down", path: "p.md", repo: "r", why: "added" }, "Sam", now);
    expect(b).toMatch(/URGENT: Sam asked for this as urgent\. Its card is due in his inbox by 10:20Z/);
    expect(b).toMatch(/first finished answer he can open/);
    expect(b).toMatch(/`late: <why, in one plain line>`/);
    const late = queueBrief({ ref: "E907-S4", title: "x", path: "p.md", repo: "r", why: "retry", urgent: true, dueBy: "2026-12-12T09:40:00Z" }, "Sam", now);
    expect(late).toMatch(/was due in his inbox at 09:40Z and is late now/);
    expect(queueBrief({ ref: "E907-S5", title: "a calm row", path: "p.md", repo: "r", why: "added" }, "Sam", now)).not.toMatch(/URGENT/);
  });
  it("a ticket-queue retry never tells the worker he just pressed", () => {
    const b = queueBrief({ ref: "E907-S3", title: "x", path: "p.md", repo: "r", why: "retry", words: "vn_28d7b08a" });
    expect(b).toMatch(/missed its step deadline/);
    expect(b).not.toMatch(/moment he pressed|sent this card back/);
  });

  it("a paused goal or paused epic gets no retry worker; his own Add still queues one", async () => {
    const calls: string[] = [];
    const launch = async (a: string) => (calls.push(a), { run: { id: "run_p" }, replayed: false });
    const s = store({
      assignments: [{ id: "as_dm", milestoneId: "ms_p", personaId: "pe_dm", enabled: false }, { id: "as_k", milestoneId: "ms_k", personaId: "pe_dm", enabled: true }],
      milestones: [{ id: "ms_p", repo: "acme/house", path: "EPIC.md", paused: true }, { id: "ms_k", repo: "acme/team", path: "docs/spines/root.md" }],
    });
    const row = { ref: "E907-S7", title: "x", path: "EPIC.md", repo: "acme/house", why: "retry" as const };
    expect(await queueNow({ store: s, launch }, { id: "ms_p" }, row)).toEqual({ error: "paused: E907-S7 waits, its goal is paused" });
    const spineText = (_r: string, p: string) => (p.includes("paused-epic") ? "## Current State\n\nStatus: paused (his word)\n" : "Status: active\n");
    const epicRow = { ref: "E907-S8", title: "x", path: "docs/spines/paused-epic.md", repo: "acme/team", why: "retry" as const };
    expect(await queueNow({ store: s, launch, spineText }, { id: "ms_k" }, epicRow)).toEqual({ error: "paused: E907-S8 waits, its epic is paused" });
    expect(await queueNow({ store: s, launch, spineText }, { id: "ms_k" }, { ...epicRow, path: "docs/spines/kernel.md" })).toMatchObject({ runId: "run_p" });
    expect(await queueNow({ store: s, launch, spineText }, { id: "ms_p" }, { ...row, why: "added" })).toMatchObject({ runId: "run_p" });
    expect(calls).toEqual(["as_k", "as_dm"]);
  });
});
