import { describe, expect, it } from "vitest";
import { stepHold, stepOf } from "../src/review/stepLive.js";

/** live means live: a blueprint step's ticket reaches review only when steps.json reads that step live. */
const doc = { steps: [{ step: 3, state: "partly", fact: "154 of 278" }, { step: 8, state: "live", fact: "6 wakes" }] };

describe("live means live", () => {
  it("reads the one step a title names", () => {
    expect(stepOf("Blueprint step 3, iteration 2: managers start on context")).toBe(3);
    expect(stepOf("build the four blueprint steps still not done")).toBeUndefined();
    expect(stepOf("Blueprint step 3 and blueprint step 7 together")).toBeUndefined();
  });
  it("holds a step that reads partly and passes one that reads live", () => {
    expect(stepHold("Blueprint step 3, iteration 3: wakes", doc)).toMatch(/step 3 reads partly .*154 of 278/);
    expect(stepHold("Blueprint step 8: the objective manager", doc)).toBeUndefined();
  });
  it("holds when the step is not read, and never holds a row that names no step", () => {
    expect(stepHold("Blueprint step 5: the Librarian", doc)).toMatch(/not read/);
    expect(stepHold("Blueprint step 8: x", undefined)).toMatch(/not read/);
    expect(stepHold("A colour fix on the inbox", undefined)).toBeUndefined();
  });
});
