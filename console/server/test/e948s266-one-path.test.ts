import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { HELD_LATE_MS, heldPastLimit, keep, LANDED_NOTE, landsAtOnce, WORDING_NOTE, type KeepItem } from "../src/review/kept.js";

/**
 * E948-S266 (the owner, 6 Dec ~20:15Z: "we should have only one path. Only one path and it's the same path for everybody,
 * not 20 different paths. It's one path and then according to the label, it takes one direction or another"): a gate hold
 * is the same for every card, at most 30 minutes; then a card with a link reaches him as it is, marked, urgent or not.
 * The urgent label only places it (his Urgent section). The Milan phone card sat "still being checked" for 40 minutes.
 */
const held = (o: Partial<KeepItem> = {}): KeepItem => ({
  id: "rv_milan",
  ref: "OX-S19",
  repo: "one-offs",
  path: "docs/spines/root.md",
  title: 'Milan phone: his chat: "As top priority we need to source the new phone" (request vn_28d7b08a)',
  status: "review",
  state: "pending_live",
  verdict: { kind: "fails-qc", reason: "not what he asked", problems: ["the Europe prices are missing"] } as KeepItem["verdict"],
  face: { about: "Milan phone", ready: { why: "urgent" }, evidence: { url: "https://shop.example/galaxy-s24" }, decision: "Which phone should we check stock for?" },
  ...o,
});

function at(iso: string) {
  const db = openDb(":memory:");
  let now = new Date(iso);
  const d = { db, now: () => now, statusOf: () => "review", pressedSince: () => false };
  return { db, d, set: (s: string) => (now = new Date(s)) };
}

describe("E948-S266 one path: every held card waits at most 30 minutes, then reaches him as it is", () => {
  it("first a quiet line, then past the limit the card itself, marked, and it takes his press", () => {
    const t = at("2026-12-06T20:08:00Z");
    const [quiet] = keep(t.d, [], [held()]);
    expect(quiet.kept).toMatchObject({ kind: "checking", urgent: true, late: false });
    expect(heldPastLimit(t.db, "", "rv_milan", new Date("2026-12-06T20:20:00Z"))).toBe(false);
    t.set(new Date(Date.parse("2026-12-06T20:08:00Z") + HELD_LATE_MS + 60_000).toISOString());
    const [card] = keep(t.d, [], [held()]) as Array<KeepItem & { landed?: { note: string } }>;
    expect(card.kept).toBeUndefined();
    expect(card.verdict.kind).toBe("card");
    expect(card.state).toBe("review");
    expect(card.landed?.note).toBe(LANDED_NOTE);
    expect((card.verdict as { reason?: string }).reason).toMatch(/The check found: not what he asked; the Europe prices are missing/);
    expect(card.face?.ready?.why).toBe("urgent"); // the label still puts it in Urgent
    expect(heldPastLimit(t.db, "", "rv_milan", new Date("2026-12-06T20:40:00Z"))).toBe(true);
  });

  it("the same for a card that is not urgent: one path", () => {
    const t = at("2026-12-06T20:08:00Z");
    const calm = held({ face: { about: "Milan phone", evidence: { url: "https://shop.example/galaxy-s24" } } });
    keep(t.d, [], [calm]);
    t.set("2026-12-06T20:39:00Z");
    const [card] = keep(t.d, [], [calm]);
    expect(card.verdict.kind).toBe("card");
  });

  it("a held card with no link to open stays a quiet line, red past the limit", () => {
    const t = at("2026-12-06T20:08:00Z");
    const nolink = held({ face: { about: "Milan phone", ready: { why: "urgent" } } });
    keep(t.d, [], [nolink]);
    t.set("2026-12-06T20:39:00Z");
    const [line] = keep(t.d, [], [nolink]);
    expect(line.kept).toMatchObject({ kind: "checking", late: true });
  });

  it("a card held only for its wording reaches him at once, marked, urgent or not; a repeat or a missing confirm still holds", () => {
    const t = at("2026-12-06T21:16:42Z");
    const words = { kind: "needs-rewriting", reason: "card needs rewriting", problems: ["point the link at the thing", "the screenshot is missing"] } as KeepItem["verdict"];
    const [card] = keep(t.d, [], [held({ verdict: words })]) as Array<KeepItem & { landed?: { note: string } }>;
    expect(card.verdict.kind).toBe("card");
    expect(card.landed?.note).toBe(WORDING_NOTE);
    expect(heldPastLimit(t.db, "", "rv_milan", new Date("2026-12-06T21:17:00Z"))).toBe(false);
    expect(landsAtOnce(words, { evidence: { url: "https://x.example/" } })).toBe(true);
    expect(landsAtOnce(words, { evidence: { url: "" } })).toBe(false);
    expect(landsAtOnce({ kind: "needs-rewriting", problems: ["the row says neither `confirm: yes` nor `confirm: no`"] }, { evidence: { url: "https://x.example/" } })).toBe(false);
  });
});
