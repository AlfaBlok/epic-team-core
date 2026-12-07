import { describe, expect, it } from "vitest";
import { decisionChoices, ENDS_HERE, KEEPS_GOING } from "@/components/review";

/**
 * E948-S282 (the owner 7 Dec on the house card "Your villa's worth": "If I answer yes to this card what's gonna happen?
 * Is it gonna come back to me ... distinguish between the things where we're answering questions but the thing will
 * keep coming versus it's now done"): each answer button says whether the work keeps going or ends here.
 */
const step = (title: string, recommend: "start" | "park" = "start") => ({ title, recommend });

describe("E948-S282 each answer says if it comes back", () => {
  it("his villa card: both answers keep going, the plot search already runs from it", () => {
    const face = {
      decision: "May plot plus villa in Gran Canaria total 205K, not 200K? We recommend yes.",
      options: ["Yes: Gran Canaria plots up to 50K, 205K in total", "No: Gran Canaria plots under 46K, 200K in total"],
      next: [step("reprice the cool plots with the 136K house", "park")],
    };
    const cs = decisionChoices(face, [{ title: "plot search", covers: "the plot search on this villa's cost" }])!;
    expect(cs.map((c) => c.fate)).toEqual([KEEPS_GOING, KEEPS_GOING]);
    expect(cs[0].sub).toMatch(/Already under way: the plot search on this villa's cost\. Its next round comes back to you as a new card\./);
    // without the running search the Yes starts nothing new: it says so
    expect(decisionChoices(face)![0].fate).toBe(ENDS_HERE);
  });
  it("a Yes that starts a step keeps going, its No ends here", () => {
    const cs = decisionChoices({ decision: "Do we look for winter lets? We recommend yes.", options: ["Yes: find winter lets", "No: park it"], next: [step("list winter lets")] })!;
    expect(cs.find((c) => c.label.startsWith("Yes"))!.fate).toBe(KEEPS_GOING);
    const no = cs.find((c) => c.label.startsWith("No"))!;
    expect(no.fate).toBe(ENDS_HERE);
    expect(no.sub).toMatch(/This card leaves your inbox and does not come back\./);
  });
  it("a Yes with no next step starts its own row, unless it keeps, closes or only confirms a check", () => {
    expect(decisionChoices({ decision: "Do we buy the phone? We recommend yes.", options: ["Yes: buy it", "No: park it"], next: [] })![0].fate).toBe(KEEPS_GOING);
    expect(decisionChoices({ decision: "Keep the new menu? We recommend yes.", options: ["Yes: keep it", "No: put the old one back"], next: [] })![0].fate).toBe(ENDS_HERE);
    expect(decisionChoices({ decision: "Does every card open a page? We recommend yes.", options: ["Yes: every card opens a page", "No: some do not"], next: [] })![0].fate).toBe(ENDS_HERE);
  });
  it("a words-only answer has no fate line: it only opens the box", () => {
    const cs = decisionChoices({ decision: "Do we go? We recommend yes.", options: ["Yes: go", "No: say what to change"], next: [] })!;
    expect(cs.find((c) => c.label.startsWith("No"))!.fate).toBe("");
  });
  // E948-S287 (he closed E948-S282 starting "a No that names work starts that work")
  it("a No that names work keeps going: it starts that work and the card's own steps stay parked", () => {
    const cs = decisionChoices({
      decision: "Do we price the Tejeda town hall plot? We recommend yes.",
      options: ["Yes: price the Tejeda plot", "No: we search plots that keep 120 m²"],
      next: [step("price the Tejeda town hall plot")],
    })!;
    const no = cs.find((c) => c.label.startsWith("No"))!;
    expect(no.fate).toBe(KEEPS_GOING);
    expect(no.start).toBe(false);
    expect(no.sub).toMatch(/^The team starts: Search plots that keep 120 m²\. price the Tejeda town hall plot stays parked on the goal\./);
    expect(decisionChoices({ decision: "Do we go? We recommend yes.", options: ["Yes: go", "No: keep it as is"], next: [] })!.find((c) => c.label.startsWith("No"))!.fate).toBe(ENDS_HERE);
  });

  // E948-S291 iteration 2 (his screenshot of E948-S293's card, 7 Dec: "Sometimes the yes is like no more questions")
  it("a check question's Yes ends the card, even while other work runs from it", () => {
    const face = { decision: "Are both OnePlus lines in your Urgent section? We recommend yes.", options: ["Yes: it is in Urgent", "No: say where you see it"], next: [] };
    // E948-S290's card was read as running from it (its followups said "none (… E948-S290's card …)")
    const cs = decisionChoices(face, [{ title: "the single ticket path" }])!;
    const yes = cs.find((c) => c.label.startsWith("Yes"))!;
    expect(yes.fate).toBe(ENDS_HERE);
    expect(yes.sub).toBe("You confirm it works. No more questions on it. This card leaves your inbox and does not come back.");
    expect(decisionChoices(face)!.find((c) => c.label.startsWith("Yes"))!.fate).toBe(ENDS_HERE);
  });
  it("a check question's Yes that starts the card's next steps still keeps going (card_qc holds that card)", () => {
    const cs = decisionChoices({ decision: "Does every card open a page? We recommend yes.", options: ["Yes: every card opens a page", "No: some do not"], next: [step("build the page check")] })!;
    expect(cs.find((c) => c.label.startsWith("Yes"))!.fate).toBe(KEEPS_GOING);
  });
});
