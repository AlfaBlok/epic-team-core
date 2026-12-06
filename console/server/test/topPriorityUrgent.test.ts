import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { heldDecision, keep, type KeepItem } from "../src/review/kept.js";
import { readyOf, saysTopPriority } from "../src/review/ready.js";

/**
 * E948-S263 (the owner, chat 6 Dec ~19:10Z, screenshot: "shouldnt this be in proper urgent???"): the Milan phone card, asked
 * "As top priority", was held by the review gate and its quiet line sat under Done while Decisions showed 0.
 */
const MILAN_TITLE =
  'One-off, TOP PRIORITY: a new phone in Milan now, his phone dropped and broke: follow-up of OX-S2. His chat 6 Dec ~19:00Z: "my phone dropped and broke. As top priority we need to source the new phone. Please do research, anything local in milan even better".';
const ev = { url: "https://example.com/phone", label: "The phone" };

describe("his top priority is urgent (E948-S263)", () => {
  it("in his quoted words, the card's source, or the row's label", () => {
    expect(saysTopPriority(MILAN_TITLE, "")).toBe(true);
    expect(saysTopPriority('One-off: phone. His chat: "as top priority we need a phone"')).toBe(true);
    expect(saysTopPriority("One-off, TOP PRIORITY: a phone")).toBe(true);
    expect(saysTopPriority("A phone", 'Sam, 6 Dec: "please, ASAP"')).toBe(true);
    expect(saysTopPriority("A phone", 'Sam, 6 Dec: "my phone dropped and broke"')).toBe(false);
    // the team's own words about priority outside his quotes and outside a label are not his
    expect(saysTopPriority("The inbox shows priority cards first: follow-up of the last one")).toBe(false);
    expect(readyOf({ words: [MILAN_TITLE], source: "", labelled: saysTopPriority(MILAN_TITLE), evidence: ev })?.why).toBe("urgent");
  });

  it("a held card's quiet line carries Urgent and Decision, never the card's words", () => {
    const db = openDb(":memory:");
    const d = { db, now: () => new Date("2026-12-06T19:02:00Z"), statusOf: () => "review", pressedSince: () => false };
    const held: KeepItem = {
      id: "rv_milan",
      ref: "OX-S1",
      repo: "one-offs",
      path: "docs/spines/root.md",
      title: MILAN_TITLE,
      status: "review",
      state: "review",
      verdict: { kind: "fails-qc" },
      face: {
        about: "Milan phone",
        source: 'Sam, 6 December: "my phone dropped and broke"',
        ready: { why: "urgent" },
        decision: "Which phone do you want? We recommend the Arese one if it has eSIM.",
        options: ["Arese €999: we ask about eSIM and pick-up", "Lainate €999: we ask that seller", "None: we close this, nothing is bought"],
      },
    };
    const out = keep(d, [], [held]);
    expect(out).toHaveLength(1);
    expect(out[0].kept).toMatchObject({ kind: "checking", shown: false, urgent: true, decision: true, subject: "Milan phone" });
    expect(out[0].face).toBeUndefined();
  });

  it("a review question that only judges finished work is no decision", () => {
    expect(heldDecision({ decision: "Does the page say it?", options: ["Yes: keep it", "Change it: say what"] })).toBe(false);
    expect(heldDecision({ decision: "Which phone do you want?" })).toBe(true);
  });
});

describe("an ask of his top priority is urgent too (E948-S263, vn_be418165)", async () => {
  const { parseAsks } = await import("../src/inbox/asks.js");
  it("quoting his top priority, or labelled top priority", () => {
    const md = (line: string) => `## Waiting on\n${line}\n`;
    expect(parseAsks(md('- [ask X0-A99 @Sam] Your words: "As top priority we need a phone". Which phone do we buy?'))[0]?.urgent).toBe(true);
    expect(parseAsks(md("- [ask X0-A98 @Sam] Which phone do we buy? — label: top priority"))[0]?.urgent).toBe(true);
    expect(parseAsks(md('- [ask X0-A97 @Sam] Your words: "a phone, whenever". Which phone?'))[0]?.urgent).toBeUndefined();
  });
});
