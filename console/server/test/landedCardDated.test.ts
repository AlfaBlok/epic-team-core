import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { keep, laterOf, type KeepItem } from "../src/review/kept.js";

/**
 * The owner, 6 Dec: "I can guarantee you that this was lost, it's not on my inbox". A request card
 * landed as it is (held for its wording), but only cards the gate passed got their inbox date. He had sent it back at
 * 23:07Z; its rework came back 23:12Z with no date, so his inbox still read it as the card he answered and hid it.
 * A card that lands now carries the time it reached him, the later of its row's review date and its landing.
 */
const held = (o: Partial<KeepItem> = {}): KeepItem => ({
  id: "rv_phone",
  ref: "E907-S3",
  repo: "one-offs",
  path: "docs/spines/root.md",
  title: 'Phones: his voice note: "I want to compare the weight, the battery"',
  status: "review",
  state: "review",
  verdict: { kind: "needs-rewriting", reason: "card needs rewriting", problems: ["the title is longer than 12 words"] } as KeepItem["verdict"],
  face: { about: "OnePlus 15 or Oppo Find X9", evidence: { url: "https://phones.example/compare/" } },
  ...o,
});

describe("a card that lands as it is carries the time it reached him", () => {
  it("no row date: the landing time", () => {
    const db = openDb(":memory:");
    const d = { db, now: () => new Date("2026-12-06T23:12:30Z"), statusOf: () => "review", pressedSince: () => false };
    const [card] = keep(d, [], [held()]) as Array<KeepItem & { inboxSince?: string; landed?: { since: string } }>;
    expect(card.verdict.kind).toBe("card");
    expect(card.inboxSince).toBe(card.landed?.since);
    expect(Date.parse(card.inboxSince!)).toBeGreaterThan(Date.parse("2026-12-06T23:07:08Z"));
  });

  it("the row's review date when it is later than an old landing", () => {
    const db = openDb(":memory:");
    const d = { db, now: () => new Date("2026-12-06T21:52:30Z"), statusOf: () => "review", pressedSince: () => false };
    keep(d, [], [held()]);
    const later = { ...d, now: () => new Date("2026-12-06T23:13:00Z") };
    const [card] = keep(later, [], [held({ inboxSince: "2026-12-06T23:12:14.000Z" } as Partial<KeepItem>)]) as Array<KeepItem & { inboxSince?: string }>;
    expect(Date.parse(card.inboxSince!)).toBeGreaterThanOrEqual(Date.parse("2026-12-06T23:12:14Z"));
  });

  it("laterOf", () => {
    expect(laterOf(undefined, "2026-12-06T23:12:30Z")).toBe("2026-12-06T23:12:30Z");
    expect(laterOf("2026-12-06T23:12:14Z", undefined)).toBe("2026-12-06T23:12:14Z");
    expect(laterOf("2026-12-06T21:52:24Z", "2026-12-06T23:12:30Z")).toBe("2026-12-06T23:12:30Z");
  });
});
