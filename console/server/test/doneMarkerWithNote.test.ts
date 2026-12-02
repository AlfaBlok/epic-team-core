import { describe, expect, it } from "vitest";
import { parseAsks } from "../src/inbox/asks.js";
import { answeredAsks, answeredSection, type Tree } from "../src/adapters/tree.js";

/**
 * The wake prompt's "Answered by …, act on these" listed ten root spine lines already consumed, each with words after
 * `· done <date>` inside its tag (a note, or a row code in place of the sha). Any `· done <YYYY-MM-DD>` in the tag is
 * consumed, whatever follows. The tags are the live root spine's of 2 Dec 2026, owner and row codes swapped for examples.
 */
const CONSUMED = [
  "- [feedback ROOT-A1 2026-11-11 @Sam · done 2026-11-11 712d48cec round 2 no new ask: the list is sent, diagnosis L-56] Your hands this week: eight small things in this order — feedback: fewer",
  "- [feedback ROOT-A4 2026-11-11 @Sam · done 2026-11-11 712d48cec round 2 no new ask: E986-S14 his own phone] A mobile line for posting, up to 25 euro a month — feedback: use my phone",
  "- [feedback ROOT-A5 2026-11-11 @Sam · done 2026-11-11 712d48cec round 2 ROOT-A11, then withdrawn: already his decision of 8 November (E946-S18)] The first testers come free — feedback: already decided",
  "- [feedback ROOT-A6 2026-11-11 @Sam · done 2026-11-11 712d48cec round 2 no new ask: withdrawn, old epics stay as they are] Clear the 15 old epic outcomes in one go — feedback: no",
  "- [answered ROOT-A7 2026-11-11 @Sam · done 2026-11-11 712d48cec round 2 no new ask: withdrawn] Name the house watch as the third product — answer: no",
  "- [feedback ROOT-A8 2026-11-11 @Sam · done 2026-11-11 712d48cec round 2 no new ask: E948-S44 and E948-S45 cards] One scoreboard on your home with five live numbers — feedback: two cards",
  "- [feedback ROOT-A9 2026-11-11 @Sam · done 2026-11-11 712d48cec round 2 no new ask: the product told to go live now] The product opens to strangers on 12 November — feedback: now",
  "- [feedback ROOT-A10 2026-11-11 @Sam · done 2026-11-11 712d48cec round 2 no new ask: the strategy page exists and you approved it on 8 November (E973-A6)] One strategy page, approved once — feedback: exists",
  "- [answered ROOT-A21 2026-11-24 @Sam · done 2026-11-24 objective startup-credits is on his list] You approve: a new objective, measured by 3 key results — answer: APPROVED",
  "- [answered ROOT-A23 2026-11-28 @Sam · done 2026-11-28 E910-S11] You approve: a new objective, run every product on one engine — answer: APPROVED",
];
/** the bare form (`· done <date> <sha>`), always skipped. */
const BARE = [
  "- [answered ROOT-A2 2026-11-11 @Sam · done 2026-11-11 712d48cec] Park the ready work that serves no red line — answer: yes",
  "- [answered ROOT-A3 2026-11-11 @Sam · done 2026-11-11 712d48cec] Posts go out on their own inside a campaign you approved — answer: yes",
  "- [answered ROOT-A14 2026-11-18 @Sam · done 2026-11-18 ba96a6f4b] Keep the weekly plan — answer: yes",
];
const OPEN = "- [answered ROOT-A46 2026-11-29 @Sam] You decide: keep waking the Alignment, or switch it off? — answer: keep it waking";

const spine = (lines: string[]) => `# Root\n\n## Waiting on\n\n${lines.join("\n")}\n`;

describe("a done marker with words after it is consumed", () => {
  it("each of the ten lines reads done with its date (and sha when it is one)", () => {
    const asks = parseAsks(spine(CONSUMED), "docs/spines/root.md");
    expect(asks.map((a) => a.code)).toEqual(["ROOT-A1", "ROOT-A4", "ROOT-A5", "ROOT-A6", "ROOT-A7", "ROOT-A8", "ROOT-A9", "ROOT-A10", "ROOT-A21", "ROOT-A23"]);
    for (const a of asks) expect(a.doneAt, a.code ?? "").toMatch(/^2026-11-\d\d$/);
    expect(asks[0].doneSha).toBe("712d48cec");
    const a23 = asks.find((a) => a.code === "ROOT-A23");
    expect(a23?.doneAt).toBe("2026-11-28");
    expect(a23?.doneSha).toBeUndefined(); // a row code, not a sha
  });

  it("the bare form still reads done", () => {
    for (const a of parseAsks(spine(BARE), "docs/spines/root.md")) expect(a.doneAt, a.code ?? "").toMatch(/^2026-11-\d\d$/);
  });

  it("the wake prompt lists only the line with no marker", () => {
    const t = { owner: { handle: "Sam" }, asks: { "docs/spines/root.md": parseAsks(spine([...CONSUMED, ...BARE, OPEN]), "docs/spines/root.md") } } as unknown as Tree;
    expect(answeredAsks(t).map((a) => a.question)).toEqual([expect.stringContaining("keep waking the Alignment")]);
    const out = answeredSection(t).join("\n");
    expect(out).not.toContain("Your hands this week");
    expect(out).not.toContain("one engine");
  });
});
