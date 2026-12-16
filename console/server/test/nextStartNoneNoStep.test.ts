import { describe, expect, it } from "vitest";
import { parseCard } from "../src/review/card.js";
import { parseFollowups } from "../src/review/followups.js";

/**
 * A card's `next: "start: none"` names no step: four times it became a ready row titled "none" that a worker then had
 * to close. Real steps still start.
 */
const card = (next: string) =>
  `---\nrow: E901-S1\ntitle: The kernel page was drawn.\ngoal: Every product keeps your requests moving.\ndelivered:\n  - ✓ The page is live.\nevidence: https://x.example/\nscreenshot: a.webp\nsource: 'Your note: "what is the problem"'\ndecision: Do we build it? We recommend yes.\n${next}---\n`;

describe("start: none starts nothing", () => {
  it("one-line next forms read as no step", () => {
    for (const n of ['next: "start: none"\n', "next: start: none\n", "next: park: none\n", "next: none\n"]) {
      const c = parseCard(card(n))!;
      expect(c.next, n).toEqual([]);
      expect(c.nextNone, n).toBe(true);
    }
  });
  it("a list item start: none is dropped, a real step kept", () => {
    const c = parseCard(card("next:\n  - 'start: none'\n  - 'start: Place the 16 paths'\n"))!;
    expect(c.next.map((n) => n.title)).toEqual(["Place the 16 paths"]);
  });
  it("the spine cell's start: none suggests nothing", () => {
    expect(parseFollowups("followups: start: none; confirm: yes — his call").suggested).toEqual([]);
    expect(parseFollowups("followups: start: Fix it — broken").suggested.map((s) => s.title)).toEqual(["Fix it"]);
  });
});
