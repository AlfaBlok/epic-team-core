import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { changeDayGoal, cleanItems, createDayGoal, dayGoalBlock, dayOf, parseDayGoal, readDayGoal, rollDay, DAY_GOAL_FILE } from "../src/dayGoal.js";
import { wakeStub } from "../src/cycle/prompts.js";

// E907-S67, his note e-b6bad4 (4 Dec): "Can we support this natively? Like, this is like the daily standup."
const AT = Date.parse("2026-12-04T11:10:00Z");
const NEXT = Date.parse("2026-12-05T07:00:00Z");
const TODAY = ["Set up Acme Clinic", "His onboarding", "The UX crank", "The landing crank"];
const seed = () => changeDayGoal("", { kind: "set", items: TODAY, by: "Sam", day: 22, source: "voice note e-b6bad4" }, AT);

describe("today's goal (E907-S67)", () => {
  it("is set once in one file, numbered, separate from key results", () => {
    const d = parseDayGoal(seed());
    expect(d.current?.date).toBe("2026-12-04");
    expect(d.current?.day).toBe(22);
    expect(d.current?.items.map((i) => i.text)).toEqual(TODAY);
    expect(d.history).toEqual([]);
    expect(DAY_GOAL_FILE).toBe("docs/day-goal.json");
  });
  it("the day turns in Madrid", () => {
    expect(dayOf(Date.parse("2026-12-04T22:59:00Z"))).toBe("2026-12-04");
    expect(dayOf(Date.parse("2026-12-04T23:01:00Z"))).toBe("2026-12-05");
  });
  it("cleans what he says: list marks off, blank lines dropped, none refused", () => {
    expect(cleanItems("- one\n\n2) two\n• three")).toEqual(["one", "two", "three"]);
    expect(() => cleanItems([" ", ""])).toThrow(/at least one/);
  });
  it("at day end open items carry to the next day, one day on, and the old day is kept", () => {
    let t = changeDayGoal(seed(), { kind: "item", index: 1, done: true }, AT);
    const d = rollDay(parseDayGoal(t), NEXT);
    expect(d.current?.date).toBe("2026-12-05");
    expect(d.current?.day).toBe(23);
    expect(d.current?.carriedFrom).toBe("2026-12-04");
    expect(d.current?.items.map((i) => i.text)).toEqual(["Set up Acme Clinic", "The UX crank", "The landing crank"]);
    expect(d.history.map((h) => [h.date, h.end, h.endedBy])).toEqual([["2026-12-04", "carried", "day end"]]);
    // a day already turned is not turned again
    t = changeDayGoal(t, { kind: "item", index: 0, done: true }, NEXT);
    expect(rollDay(parseDayGoal(t), NEXT).history).toHaveLength(1);
  });
  it("at day end it closes when every item is done, or when he chose close", () => {
    let t = seed();
    for (const i of [0, 1, 2, 3]) t = changeDayGoal(t, { kind: "item", index: i, done: true }, AT);
    expect(rollDay(parseDayGoal(t), NEXT)).toMatchObject({ current: null, history: [{ end: "closed" }] });
    const c = changeDayGoal(seed(), { kind: "atDayEnd", value: "close" }, AT);
    expect(rollDay(parseDayGoal(c), NEXT)).toMatchObject({ current: null, history: [{ end: "closed" }] });
  });
  it("he can close it now, or set a new one (the old one kept as replaced)", () => {
    const closed = parseDayGoal(changeDayGoal(seed(), { kind: "close", by: "Sam" }, AT));
    expect(closed.current).toBeNull();
    expect(closed.history[0]).toMatchObject({ end: "closed", endedBy: "Sam" });
    const again = parseDayGoal(changeDayGoal(seed(), { kind: "set", items: ["Only the landing"], by: "Sam" }, AT));
    expect(again.current?.day).toBe(22);
    expect(again.history[0].end).toBe("replaced");
    expect(() => changeDayGoal(JSON.stringify({ current: null, history: [] }), { kind: "close", by: "Sam" }, AT)).toThrow(/no goal/);
  });
  it("the wake block names the day, each item, and how to tick it", () => {
    const b = dayGoalBlock(parseDayGoal(changeDayGoal(seed(), { kind: "item", index: 1, done: true }, AT)), "Sam");
    expect(b.split("\n")[0]).toBe("## Today's goal (Sam's daily standup, day 22, Fri 4 Dec): 3 of 4 open");
    expect(b).toContain("1. Set up Acme Clinic");
    expect(b).toContain("2. [done] His onboarding");
    expect(b).toContain("today: <n>");
    expect(b).toContain("scripts/day_goal.py tick <n>");
    // the day goal never parks his own asks
    expect(b).toContain("Sam's own asks come first, above this goal too");
    expect(b).toContain("`today: none` is never a reason to leave it waiting");
    expect(dayGoalBlock(undefined, "Sam")).toBe("");
  });
  it("the wake message shows it first, before the Read first lines", () => {
    const block = dayGoalBlock(parseDayGoal(seed()), "Sam");
    const first = [block, "Read first (EpicTeam: Get to EpicTeam MVP):\n- Where we are now: x"].join("\n\n");
    const stub = wakeStub("http://c", "a1", { first });
    expect(stub.indexOf("## Today's goal")).toBeGreaterThan(-1);
    expect(stub.indexOf("## Today's goal")).toBeLessThan(stub.indexOf("Read first ("));
  });
  it("reads the workspace data's file and turns the day on read", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "daygoal-"));
    fs.mkdirSync(path.join(dir, "docs"));
    fs.writeFileSync(path.join(dir, DAY_GOAL_FILE), seed());
    expect(readDayGoal(dir, AT)?.stale).toBe(false);
    const r = readDayGoal(dir, NEXT);
    expect(r?.stale).toBe(true);
    expect(r?.doc.current?.day).toBe(23);
    const g = createDayGoal({ home: () => dir, writer: () => undefined, who: () => "Sam", now: () => AT });
    expect(g.block()).toContain("day 22");
    expect(g.state().current?.items).toHaveLength(4);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

import { objectivesContext } from "../src/desk/hisObjectives.js";
describe("the desk reads his message against today's goal (E907-S67)", () => {
  it("its objectives block names today's items and how to set them by chat", () => {
    const today = dayGoalBlock(parseDayGoal(seed()), "Sam");
    const input = { nodes: [{ id: "a", kind: "pursuit", name: "a", rank: 1, headline: "Objective a", greens: 0, total: 1, keyResults: [] }] } as never;
    const b = objectivesContext({ refreshedAt: "2026-12-04T11:00Z", objectives: [] }, input, AT, "the onboarding is done", today);
    expect(b).toContain("Today's goal (Sam's daily standup, day 22");
    expect(b).toContain("3. The UX crank");
    expect(b).toContain("scripts/day_goal.py set");
    expect(b).not.toContain("This is what the whole team");
    expect(objectivesContext({ refreshedAt: "2026-12-04T11:00Z", objectives: [] }, input, AT, "x")).not.toContain("Today's goal");
  });
});
