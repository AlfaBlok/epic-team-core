import { describe, expect, it } from "vitest";
import { plainProblem } from "../src/review/card.js";

// E948-S263 (6 Dec: his urgent Milan phone cards held as "names a row code" for "Galaxy S24"): a phone model is not a row code
describe("row codes on a card", () => {
  it("a phone model after its brand passes", () => {
    expect(plainProblem("the decision", "Which phone do you want? We recommend the Galaxy S24 at CeX.", 15)).toBeUndefined();
  });
  it("a bare S number and a full row code are still row codes", () => {
    expect(plainProblem("the look line", "See S24 on the page.", 14)).toMatch(/row code/);
    expect(plainProblem("the look line", "Raised on E907-S3.", 14)).toMatch(/row code/);
  });
});
