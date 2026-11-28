import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { appsOf, parsePursuits } from "../src/pursuits.js";

// an objective's `apps` (the skins whose sidebar lists it) is read from the one objectives file.
describe("apps on an objective", () => {
  it("keeps lower-case ids and drops anything else", () => {
    expect(appsOf(["social", "Bad", 3])).toEqual(["social"]);
    expect(appsOf([])).toBeUndefined();
    expect(appsOf("social")).toBeUndefined();
  });
  it("parsePursuits carries it", () => {
    const doc = parsePursuits(JSON.stringify({ version: 1, pursuits: [{ id: "a", name: "A: Do a", greenWhen: "x", lines: [], apps: ["social"] }, { id: "b", name: "B: Do b", greenWhen: "x", lines: [] }] }));
    expect(doc.pursuits.map((p) => p.apps)).toEqual([["social"], undefined]);
  });
});
