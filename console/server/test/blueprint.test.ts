import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { blueprintDiagram, blueprintRel, gapMotion, parseBlueprint, phoneTwins, readBlueprint, sectionLabels, ticketState } from "../src/blueprint.js";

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
  // Round 2 of the labels, his note 15 Dec: "having a ticket attached, but is the ticket itself moving? ... Yes or no man?"
  it("says for each gap whether its ticket moves now, the one decision or none", () => {
    const now = Date.parse("2026-12-16T00:00Z");
    const tickets = [
      { repo: "home", id: "E901-S1", status: "active", owner: "run_aaaaaaaa-1 — claimed", last_moved: "2026-12-10" },
      { repo: "home", id: "E901-S2", status: "review", owner: null, last_moved: "2026-12-15" },
      { repo: "home", id: "E901-S3", status: "done (approved by Sam 2026-12-14)", owner: null, last_moved: "2026-12-14" },
      { repo: "home", id: "E901-S4", status: "active", owner: null, last_moved: "2026-12-01" },
      { repo: "home", id: "E901-S5", status: "draft", owner: null, last_moved: "2026-12-08" },
    ];
    const m = gapMotion(
      [
        { id: "R1", fix: { ticket: "E901-S1", name: "Worker on it" } },
        { id: "R2", fix: { ticket: "E901-S2" } },
        { id: "R2c", fix: { ticket: "E901-S2", reviewDecision: "Does intake give one ticket? We recommend yes." } },
        { id: "R3", fix: { ticket: "E901-S3" } },
        { id: "R4", fix: { ticket: "E901-S4" } },
        { id: "R5", claim: "No ticket at all", fix: { verdict: "none" } },
        { id: "R6", fix: { ticket: "E901-S5", decision: "Restart the fix? We recommend yes.", ask: "E901-A1" } },
      ],
      { tickets, now, running: (code, owner) => code === "E901-S1" && !!owner, lastStep: (_r, code) => (code === "E901-S1" ? { text: "E901-S1 E902-S4: built it", at: "2026-12-15T23:00:00.000Z" } : undefined) },
    );
    expect(m.gaps.map((g) => [g.gap, g.status])).toEqual([["R1", "moving"], ["R2", "you"], ["R2c", "you"], ["R3", "hollow"], ["R4", "still"], ["R5", "none"], ["R6", "you"]]);
    expect(m.answer).toBe("partly");
    expect(m.counts).toEqual({ moving: 1, you: 3, still: 1, hollow: 1, none: 1 });
    expect(m.gaps[2].decision).toBe("Does intake give one ticket? We recommend yes. Answer on its card in your inbox.");
    expect(m.gaps[0]).toMatchObject({ name: "Worker on it", decision: null, tickets: [{ code: "E901-S1", state: "in work", worker: true, last: { text: "built it" } }] });
    expect(m.gaps[1].decision).toBe("Does it now hold that r2? Answer yes or no on its card in your inbox.");
    expect(m.gaps[5].name).toBe("No ticket at all");
    expect(m.gaps[6]).toMatchObject({ decision: "Restart the fix? We recommend yes.", ask: "E901-A1", tickets: [{ state: "not started", worker: false }] });
    // his note 16 Dec: a gap with no plan ticket reads the rows its own status names, never "nobody on it"
    const own = gapMotion([{ id: "R20", instead: "amber: built 15 Dec (E901-S3): ranks wake by order", fix: { verdict: "none" } }], { tickets, now, running: () => false, lastStep: () => undefined });
    expect(own.gaps[0]).toMatchObject({ status: "hollow", tickets: [{ code: "E901-S3", state: "closed" }] });
    expect(ticketState("parked by Sam")).toBe("parked");
    expect(ticketState(undefined)).toBe("not found");
  });
});
