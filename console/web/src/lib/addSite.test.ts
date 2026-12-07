import { describe, expect, it } from "vitest";
import { patternFromInput } from "./addSite";

describe("add a site", () => {
  it("turns what he types into a pattern that covers the site and its www", () => {
    expect(patternFromInput("leboncoin.fr")).toEqual({ pattern: "*.leboncoin.fr" });
    expect(patternFromInput("https://www.leboncoin.fr/ad/x")).toEqual({ pattern: "*.leboncoin.fr" });
    expect(patternFromInput("leboncoin.*")).toEqual({ pattern: "*.leboncoin.*" });
    expect(patternFromInput("*.x.com")).toEqual({ pattern: "*.x.com" });
    expect(patternFromInput("leboncoin")).toHaveProperty("error");
    expect(patternFromInput("*.com")).toHaveProperty("error");
    expect(patternFromInput("bad site.fr")).toHaveProperty("error");
  });
});
