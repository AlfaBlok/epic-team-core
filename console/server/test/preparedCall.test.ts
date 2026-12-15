import { describe, expect, it } from "vitest";
import { boardOpening, campaignOpening, cut, objectiveOpening, objectiveRule, HELD, PREPARED_RULE, sayable } from "../src/voice/prepared.js";
import { greetingOf, GREETING_LEAD, withGreeting } from "../src/voice/voice.js";
import { objectiveCallInstructions } from "../src/voice/levelCall.js";

/** every call of his phone directory opens prepared, on its own status and our proposal. */

const card = (over: Partial<Parameters<typeof objectiveOpening>[0]> = {}) => ({
  id: "acme-launch",
  name: "Acme: Launch Acme",
  light: "red",
  krs: "1 of 3 key results green",
  stands: "not moved today",
  keyResults: [
    { label: "Site live", state: "green", value: "yes", target: "yes", tickets: [] },
    { label: "Testers using it daily", state: "red", value: "0", target: "5", tickets: ["E907-S3"] },
    { label: "Posts a day", state: "red", value: "1", target: "3", tickets: [] },
  ],
  ...over,
});

describe("prepared call openings ", () => {
  it("an objective's manager says who it is, where it stands, and that it leads through the big things", () => {
    const o = objectiveOpening(card());
    // his call_edd801b7 (29 Nov: "jumping into a speech"; who, then what is on his mind; the status held back
    expect(o).toMatch(/^Hi \w+, the manager of Acme: Launch Acme here\. What's on your mind\? \|\|held\|\| In one line: 1 of 3 key results green\. You lead him through 2 big things, one at a time, starting with the first\.$/);
    expect(o).not.toContain('"');
    expect(objectiveRule(card())).toContain("for the first one: we open work this week on 'Posts a day', since nothing moves it yet.");
    expect(objectiveRule(card())).toContain("2. This week's one step");
  });

  it("a ready pitch is the proposal it holds; else his first open question, without codes", () => {
    expect(objectiveRule(card(), { onboarding: "## The pitch (phase 3)\n1. What we found: x" })).toContain("for the first one: I walk you through the one-week plan we prepared");
    expect(objectiveRule(card(), { onboarding: "## The pitch (phase 3)\n1. What we found: x", asks: ["Question: Keep the 49 price?"] })).toMatch(/\d\. Waiting on him in his inbox, to ask and settle on this call: Question: Keep the 49 price/);
    const k = card({ keyResults: [{ label: "Testers", state: "red", value: "0", target: "5", tickets: ["E907-S3"] }] });
    expect(objectiveRule(k, { open: ["Does Sam keep the prices? (card E907-S4)"] })).toContain("for the first one: we settle one open question first: does Sam keep the prices?");
  });

  it("a campaign's manager reads its spine's Status and Next action", () => {
    const o = campaignOpening("Acme testers", ["Status: 3 testers, none daily (see [page](http://x)).", "Next action: send the voice-note welcome to the 16 mails (E907-S5)."]);
    expect(o).toBe(`Hi ${o.split(" ")[1].replace(",", "")}, the Acme testers manager here. What's on your mind? ||held|| Where we stand: 3 testers, none daily (see page). Our proposal: send the voice-note welcome to the 16 mails.`);
  });

  it("the board counts green, names his top five in his order by full name, and starts with the first", () => {
    const o = boardOpening([{ name: "House: Buy a house", light: "red" }, { name: "Acme: Launch Acme", light: "red" }, { name: "Cars: Launch the car bots", light: "green" }, { name: "X: Y", light: "red" }], "Team desk manager");
    // his vn_edf2a6fd, 15 Dec: "launch on the top objective at this moment": his number one is named first
    expect(o).toContain("your Team desk manager here. Your number one right now is House: Buy a house: start there, or what's on your mind? ||held|| He has 4 live objectives");
    expect(o).toContain("1 green. His top 4, in his order: House: Buy a house, Acme: Launch Acme, Cars: Launch the car bots and X: Y; red among them: House: Buy a house and Acme: Launch Acme and X: Y");
    expect(o).toMatch(/we start with his number one, House: Buy a house, agree its step for this week, then go down his order\.$/);
  });

  it("the prepared line replaces the call's greeting, read back as the greeting", () => {
    const ins = `${objectiveCallInstructions("Acme: Launch Acme")}\n${PREPARED_RULE}`;
    const line = objectiveOpening(card());
    const out = withGreeting(ins, line);
    expect(greetingOf(out)).toBe(line.split(HELD)[0]);
    expect(out).toContain("(Held back from the greeting, said only when he asks where we stand or wants you to lead: In one line: 1 of 3 key results green.");
    expect(out.split(GREETING_LEAD).length).toBe(2);
    expect(withGreeting(ins, undefined)).toBe(ins);
    expect(PREPARED_RULE).toMatch(/never ask any of them again/);
  });

  it("a manager with its own name greets by it", () => {
    expect(objectiveOpening(card(), { person: "Ana" })).toMatch(/^Hi \w+, Ana here, the manager of Acme: Launch Acme\. What's on your mind\?/);
    expect(boardOpening([{ name: "A: B", light: "red" }], "Team desk manager", "Lea")).toMatch(/^Hi \w+, Lea here, your Team desk manager\. Your number one right now is A: B: start there, or what's on your mind\? \|\|held\|\| He has 1 live objectives/);
  });

  it("the folded objectives are not in the manager's name", () => {
    expect(objectiveOpening(card({ name: "Hub: Launch Hub (with: Hub: Finish the move, Hub: Get…" }))).toMatch(/^Hi \w+, the manager of Hub: Launch Hub here\./);
  });

  it("spoken words: no links, codes or cut words", () => {
    expect(sayable("see [the page](https://a.b) E907-S3 run_abc-1 now")).toBe("see the page now");
    expect(cut("one two three four five", 12)).toBe("one two");
  });
});
