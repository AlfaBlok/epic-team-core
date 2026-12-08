import { describe, expect, it } from "vitest";
import { keepsOrClosesOnly } from "../src/review/followups.js";

// E948-S310: a card note that only keeps or closes closes the card; one that asks for more starts a round.
describe("keepsOrClosesOnly", () => {
  it("closes on his exact note", () => {
    expect(keepsOrClosesOnly("I will keep the Honor. Uh, the thing that is not clear to me is why keep the Honor, uh, makes a new, a new round happen. If I keep the Honor, that's it. We can close it.")).toBe(true);
  });
  it("closes on short keep or close notes", () => {
    for (const n of ["Keep it.", "We can close it.", "That's it, close it.", "OK, I will keep the phone.", "Great, thanks. Mark it complete."]) expect(keepsOrClosesOnly(n), n).toBe(true);
  });
  it("starts a round when the note asks for more", () => {
    for (const n of [
      "I will keep the Honor. Can you also check which case fits it?",
      "I will keep the Honor. Find me a screen protector at Unieuro.",
      "What are other retail outlets? Something like El Corte Inglés.",
      "Can you do scatter plots of price and battery size?",
      "Don't close it, I still want the Find X9 prices.",
      "I will not keep the Honor, let's swap it.",
      "Looks nice",
      "",
    ]) expect(keepsOrClosesOnly(n), n).toBe(false);
  });
});
