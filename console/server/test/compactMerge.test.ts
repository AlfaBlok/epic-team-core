import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { mergeCompact, parseCompact } from "../src/inbox/compactGroups.js";
import { mountReview, type Review, type ReviewItem } from "../src/review/review.js";

// E948-S245 (note e-25438b, 3 Dec: "is it three tickets all with a slightly different position, or ... like one ticket?"):
// a topic's plain review cards are ONE card in his inbox; his one answer reaches every member row; a card that asks its own
// choice keeps its own card beside it.
const face = (title: string, extra: Record<string, unknown> = {}) => ({
  project: { name: "p" },
  goal: { text: "g", code: "EPIC-907" },
  tasks: { done: 1, total: 2 },
  title,
  taskGoal: "t",
  delivered: [{ text: `${title} was made`, ok: true }],
  evidence: { url: `http://x/${title}`, label: "Open" },
  tree: [],
  next: [],
  closesGoal: false,
  openInGoal: [],
  ...extra,
});
const item = (id: string, ref: string, extra: Partial<ReviewItem> = {}): ReviewItem =>
  ({ id, ref, repo: "repo-a", path: "docs/spines/e.md", title: ref, liveUrl: "", status: "review", state: "review", createdAt: `2026-12-0${ref.slice(-1)}`, links: [], closes: {}, verdict: { kind: "card" }, face: face(ref), ...extra }) as unknown as ReviewItem;

const file = parseCompact(
  JSON.stringify({
    at: "2026-12-03T12:00:00Z",
    groups: [
      {
        id: "leads",
        topic: "Topic A",
        page: "http://h:19244/leads/",
        members: [{ id: "rv_1" }, { id: "rv_2" }, { id: "rv_old", repo: "repo-a", ref: "E907-S3" }],
        apart: [{ id: "rv_buy", why: "it asks its own choice" }],
        card: {
          id: "cg~leads",
          about: "Topic A",
          title: "3 finished pieces on Topic A, one read.",
          delivered: [{ text: "a (E907-S1)", ok: true }],
          evidence: { url: "http://h:19244/leads/", label: "Read all 3 on one page" },
          decision: "Are these 3 right? The team recommends yes. Your answer settles all 3.",
        },
      },
      { id: "topic-b", topic: "Topic B", members: [{ id: "rv_h1" }, { id: "rv_h2" }] },
    ],
  }),
);

const list = () => [
  item("rv_0", "E909-S0"),
  item("rv_1", "E907-S1", { suggested: [{ title: "next a", recommend: "start" }, { title: "later b", recommend: "park" }] } as Partial<ReviewItem>),
  item("rv_h1", "E908-S1"),
  item("rv_2", "E907-S2"),
  item("rv_new_id", "E907-S3"), // its card id changed since the pass: found by its row
  item("rv_buy", "E907-S9", { face: face("Buy the phone at 844 euros?", { decision: "Buy the phone at 844 euros?" }) } as Partial<ReviewItem>),
  item("rv_h2", "E908-S2"),
];

describe("inbox compaction merges a topic into ONE card (E948-S245)", () => {
  it("the members leave the list; one card stands where the first was, naming each; the count drops", () => {
    const out = mergeCompact(list(), file);
    expect(out.map((i) => i.id)).toEqual(["rv_0", "cg~leads", "rv_h1", "rv_buy", "rv_h2"]);
    const one = out[1];
    expect(one.face?.title).toBe("3 finished pieces on Topic A, one read.");
    expect(one.face?.evidence.url).toBe("http://h:19244/leads/");
    expect(one.face?.next).toEqual([]);
    expect(one.face?.options).toBeUndefined();
    expect(one.merged?.members.map((m) => m.ref)).toEqual(["E907-S1", "E907-S2", "E907-S3"]);
    // the card that asks its own choice keeps its own card, beside the topic's one card
    expect(out[3].compact?.id).toBe("leads");
    expect(one.compact?.id).toBe("leads");
    // a topic with no one card (two decisions) still sits side by side, each its own card
    expect(out[2].compact?.id).toBe("topic-b");
  });
  it("one member left listed is its own card again, nothing merged", () => {
    const out = mergeCompact(list().filter((i) => !["rv_2", "rv_new_id"].includes(i.id)), file);
    expect(out.map((i) => i.id)).toContain("rv_1");
    expect(out.map((i) => i.id)).not.toContain("cg~leads");
  });
  it("a file with no one card changes nothing but the side-by-side stamp", () => {
    const plain = parseCompact(JSON.stringify({ groups: [{ id: "leads", topic: "T", members: [{ id: "rv_1" }, { id: "rv_2" }] }] }));
    expect(mergeCompact(list(), plain).map((i) => i.id)).toEqual(list().map((i) => i.id));
  });
});

describe("one answer on the one card reaches every member (E948-S245)", () => {
  const app = () => {
    const calls: string[] = [];
    const ok = (id: string) => ({ item: list().find((i) => i.id === id)! });
    const review = {
      list: async () => list(),
      complete: async (id: string, pick: unknown) => (calls.push(`complete ${id} ${JSON.stringify(pick)}`), ok(id)),
      approve: async (id: string) => (calls.push(`approve ${id}`), ok(id)),
      relaunch: async (id: string, fb: string) => (calls.push(`relaunch ${id} ${fb}`), id === "rv_2" ? { error: 409 as const, code: "not_in_review", message: "moved on" } : ok(id)),
      deny: async (id: string, why: string) => (calls.push(`deny ${id} ${why}`), ok(id)),
      snooze: async (id: string, until: string | undefined, park: boolean) => (calls.push(`snooze ${id} ${park}`), ok(id)),
    } as unknown as Review;
    const api = new Hono();
    mountReview(api, review, { listMilestones: () => [] } as never, undefined, undefined, () => file);
    return { api, calls };
  };
  const post = (api: Hono, path: string, body?: unknown) => api.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });

  it("Yes closes each member approved, each starting the next steps its own Yes would", async () => {
    const { api, calls } = app();
    const r = await post(api, "/review-items/cg~leads/approve");
    expect(r.status).toBe(200);
    expect(calls).toEqual([`complete rv_1 {"start":[0],"park":[1]}`, `complete rv_2 {"start":[],"park":[]}`, `complete rv_new_id {"start":[],"park":[]}`]);
    const j = (await r.json()) as ReviewItem;
    expect(j.id).toBe("cg~leads");
    expect(j.fanned?.done).toEqual(["E907-S1", "E907-S2", "E907-S3"]);
  });
  it("the card's own Mark complete is the same Yes on each", async () => {
    const { api, calls } = app();
    await post(api, "/review-items/cg~leads/complete", { start: [], park: [] });
    expect(calls[0]).toBe(`complete rv_1 {"start":[0],"park":[1]}`);
    expect(calls).toHaveLength(3);
  });
  it("his feedback goes to each; a member that refuses stays its own card and says so", async () => {
    const { api, calls } = app();
    const r = await post(api, "/review-items/cg~leads/relaunch", { feedback: "make them shorter" });
    expect(calls).toEqual(["relaunch rv_1 make them shorter", "relaunch rv_2 make them shorter", "relaunch rv_new_id make them shorter"]);
    const j = (await r.json()) as ReviewItem;
    expect(j.fanned).toEqual({ done: ["E907-S1", "E907-S3"], failed: [{ ref: "E907-S2", message: "moved on" }] });
  });
  it("Park parks each; Decline declines each; never the card that asks its own choice", async () => {
    const { api, calls } = app();
    await post(api, "/review-items/cg~leads/snooze", { days: 3, park: true });
    await post(api, "/review-items/cg~leads/deny", { reason: "not now" });
    expect(calls).toEqual(["snooze rv_1 true", "snooze rv_2 true", "snooze rv_new_id true", "deny rv_1 not now", "deny rv_2 not now", "deny rv_new_id not now"]);
    expect(calls.some((c) => c.includes("rv_buy"))).toBe(false);
  });
  it("a one card the pass no longer has is a 404, nothing pressed", async () => {
    const { api, calls } = app();
    const r = await post(api, "/review-items/cg~gone/approve");
    expect(r.status).toBe(404);
    expect(calls).toEqual([]);
  });
  it("a plain card's press is unchanged", async () => {
    const { api, calls } = app();
    await post(api, "/review-items/rv_0/approve");
    expect(calls).toEqual(["approve rv_0"]);
  });
});

describe("Bring it back on the one card brings back each member row (E948-S245)", () => {
  it("each member row with its spine is reopened; a plain card's Bring it back is unchanged", async () => {
    const { mountAfterClose } = await import("../src/review/afterClose.js");
    const calls: string[] = [];
    const a = { reopen: async (b: { ref?: string; id?: string }) => (calls.push(`${b.ref} ${b.id}`), { status: "review" as const }), recent: () => [], comment: async () => ({}) };
    const f = parseCompact(JSON.stringify({ groups: [{ id: "leads", topic: "T", members: [{ id: "rv_1", repo: "repo-a", path: "docs/spines/e.md", ref: "E907-S1" }, { id: "rv_2", repo: "repo-a", path: "docs/spines/e.md", ref: "E907-S2" }], card: { id: "cg~leads", title: "2 on T", delivered: [], evidence: { url: "http://h/" } } }] }));
    const api = new Hono();
    mountAfterClose(api, a as never, () => f);
    const go = (body: unknown) => api.request("/review-items/reopen", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await go({ id: "cg~leads", repo: "repo-a", path: "docs/spines/e.md", ref: "cg-leads" })).status).toBe(200);
    expect(calls).toEqual(["E907-S1 rv_1", "E907-S2 rv_2"]);
    await go({ id: "rv_9", repo: "repo-a", path: "docs/spines/e.md", ref: "E909-S9" });
    expect(calls.at(-1)).toBe("E909-S9 rv_9");
  });
});
