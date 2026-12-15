import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { blueprintDiagram, blueprintRel, parseBlueprint, phoneTwins, readBlueprint, sectionLabels } from "../src/blueprint.js";

// an EpicTeam objective's Blueprint chapter (his 28 Nov 12:47Z words, ^e-497258).
describe("Blueprint chapter", () => {
  it("reads what is being built, its hard truths and its parts", () => {
    const b = parseBlueprint("# Blueprint: X\n\nOne console.\n\n## Hard truths\n- One engine.\n- The repo is the source.\n\n## Blueprint\n- Console: screens.\n", "p.md");
    expect(b).toEqual({ path: "p.md", present: true, what: "One console.", truths: ["One engine.", "The repo is the source."], parts: ["Console: screens."] });
  });
  it("says not present when the file is missing, and refuses an id that is not one", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bp-"));
    expect(readBlueprint(dir, "one-engine")).toEqual({ path: blueprintRel("one-engine"), present: false, truths: [], parts: [] });
    expect(readBlueprint(dir, "../x")).toBeUndefined();
    fs.mkdirSync(path.join(dir, path.dirname(blueprintRel("a"))), { recursive: true });
    fs.writeFileSync(path.join(dir, blueprintRel("a")), "# B\n\n## Hard truths\n- T\n");
    expect(readBlueprint(dir, "a")).toMatchObject({ present: true, truths: ["T"], parts: [] });
    fs.mkdirSync(path.join(dir, "docs/blueprint"), { recursive: true });
    fs.writeFileSync(path.join(dir, "docs/blueprint/README.md"), "# How it is built\n");
    expect(readBlueprint(dir, "a")?.engine).toEqual({ path: "docs/blueprint/README.md", text: "# How it is built\n" });
    expect(readBlueprint(dir, "none")).toMatchObject({ present: false, engine: { path: "docs/blueprint/README.md" } });
  });
  it("an objective whose blueprint is the engine's shows that one text as its own", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bp-"));
    fs.mkdirSync(path.join(dir, path.dirname(blueprintRel("one-engine"))), { recursive: true });
    fs.writeFileSync(path.join(dir, blueprintRel("one-engine")), "# Blueprint: Kernel\n\nSee: docs/blueprint/README.md\n");
    fs.mkdirSync(path.join(dir, "docs/blueprint"), { recursive: true });
    fs.writeFileSync(path.join(dir, "docs/blueprint/README.md"), "# The one blueprint\n\nOne engine.\n\n## Hard truths\n- T\n");
    expect(readBlueprint(dir, "one-engine")).toEqual({
      path: "docs/blueprint/README.md",
      present: true,
      what: "One engine.",
      truths: ["T"],
      parts: [],
      engine: { path: "docs/blueprint/README.md", text: "# The one blueprint\n\nOne engine.\n\n## Hard truths\n- T\n", own: true },
    });
    // any other target is not followed
    fs.writeFileSync(path.join(dir, blueprintRel("one-engine")), "# B\n\nSee: ../secret.md\n");
    expect(readBlueprint(dir, "one-engine")?.engine?.own).toBeUndefined();
  });
  // his ask 15 Dec: "mark ... its section with a label that says whether this is live, this is pl[anned]"
  it("carries each section's label and the deviation read from gaps.json, and drops a bad label", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bp-"));
    expect(sectionLabels(dir)).toEqual({});
    fs.mkdirSync(path.join(dir, "docs/blueprint"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "docs/blueprint/gaps.json"),
      JSON.stringify({
        sections: [
          { heading: "The tree", label: "live", why: "R5 green", gaps: [] },
          { heading: "Odd", label: "done", why: "x" },
        ],
        read: { line: "Delivering, with 1 deviation", deviations: [{ gap: "R6", claim: "Same place", section: "The tree", verdict: "call" }] },
      }),
    );
    expect(sectionLabels(dir)).toEqual({
      sections: [{ heading: "The tree", label: "live", why: "R5 green" }],
      read: { line: "Delivering, with 1 deviation", deviations: [{ gap: "R6", claim: "Same place", section: "The tree", verdict: "call" }] },
    });
    fs.writeFileSync(path.join(dir, "docs/blueprint/gaps.json"), "{not json");
    expect(sectionLabels(dir)).toEqual({});
  });
  // his vn_85fc3d71 (3 Dec): the blueprint told in diagrams, each served from docs/blueprint/diagrams
  it("serves a blueprint diagram by its plain name only", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bp-"));
    fs.mkdirSync(path.join(dir, "docs/blueprint/diagrams"), { recursive: true });
    fs.writeFileSync(path.join(dir, "docs/blueprint/diagrams/kernel.svg"), "<svg/>");
    expect(blueprintDiagram(dir, "kernel.svg")?.body.toString()).toBe("<svg/>");
    expect(blueprintDiagram(dir, "kernel.svg")?.type).toBe("image/svg+xml");
    fs.writeFileSync(path.join(dir, "docs/blueprint/diagrams/deck-wheel.webp"), "RIFF");
    expect(blueprintDiagram(dir, "deck-wheel.webp")?.type).toBe("image/webp");
    expect(blueprintDiagram(dir, "x.png")).toBeUndefined();
    expect(blueprintDiagram(dir, "missing.svg")).toBeUndefined();
    expect(blueprintDiagram(dir, "../README.md")).toBeUndefined();
    expect(blueprintDiagram(undefined, "kernel.svg")).toBeUndefined();
  });
  // his chat 15 Dec: "why is the blueprint section in the kernel objective empty?????"
  it("names the diagrams that have a phone twin", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bp-phone-"));
    fs.mkdirSync(path.join(dir, "docs", "blueprint", "diagrams"), { recursive: true });
    for (const n of ["tree.svg", "tree-phone.svg", "loop.svg", "odd-phone.svg"]) fs.writeFileSync(path.join(dir, "docs", "blueprint", "diagrams", n), "<svg/>");
    expect(phoneTwins(dir)).toEqual(["tree.svg"]);
    fs.writeFileSync(path.join(dir, "docs", "blueprint", "README.md"), "# The one blueprint\n");
    fs.mkdirSync(path.dirname(path.join(dir, blueprintRel("kernel"))), { recursive: true });
    fs.writeFileSync(path.join(dir, blueprintRel("kernel")), "# Kernel\n\nSee: docs/blueprint/README.md\n");
    expect(readBlueprint(dir, "kernel")?.engine?.phones).toEqual(["tree.svg"]);
    expect(phoneTwins(path.join(dir, "none"))).toEqual([]);
  });
});
