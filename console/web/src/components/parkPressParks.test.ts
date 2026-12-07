import { describe, expect, it } from "vitest";
import { decisionChoices } from "@/components/review";

/**
 * E948-S243 (a world's desk note, 4th time): a button whose answer says not now (Park, Keep looking) parks every
 * next step, and a step the card itself marks `park:` is never sent as started. The cards are the real ones he pressed.
 */
const step = (title: string, recommend: "start" | "park" = "start") => ({ title, recommend });
const pressed = (options: string[], label: string, next = [step("a viewing plan")]) =>
  decisionChoices({ decision: "Shall we go ahead? We recommend yes.", options, next })!.find((c) => c.label === label)!;

describe("E948-S243 Park buttons park", () => {
  it("a Keep looking button parks", () => {
    expect(pressed(["Yes: plan a town viewing day", "Keep looking: more Dutch homes, further out", "Park: stop the Dutch house search"], "Keep looking: more Dutch homes, further out").start).toBe(false);
  });
  it("Park: show me more first parks", () => {
    const c = pressed(["Yes: ask the agents for viewings", "Park: show me more first"], "Park: show me more first", [step("ask the agents for viewings"), step("day 5 of the daily homes")]);
    expect(c.start).toBe(false);
    expect(c.sub).toMatch(/stay parked/);
  });
  it("Park: keep the year as a plan parks; its Yes names only the step the card starts", () => {
    const next = [step("list furnished the coast winter lets from 13 Dec"), step("list the city summer flats for June", "park")];
    const opts = ["Yes: we find winter lets in the coast", "Park: keep the year as a plan"];
    expect(pressed(opts, "Park: keep the year as a plan", next).start).toBe(false);
    const yes = pressed(opts, "Yes: we find winter lets in the coast", next);
    expect(yes.start).toBe(true);
    expect(yes.sub).toBe("The team starts: list furnished the coast winter lets from 13 Dec. Its next round comes back to you as a new card.");
  });
  it("Try it starts and Park it parks", () => {
    const opts = ["Try it: the partner tests it with 10 builders", "Park it: the page stays, nothing is built"];
    expect(pressed(opts, "Try it: the partner tests it with 10 builders").start).toBe(true);
    expect(pressed(opts, "Park it: the page stays, nothing is built").start).toBe(false);
  });
});
