import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ownLearnings, parseChapterSummary, parseSpineLearnings, wheelLearnings } from "../src/learnings.js";

// What each objective or campaign learned, on its Learnings tab, read where it is written. The owner: "where are
// learnings, man?" and "Show the epic learnings on the Learnings tab".
const spine = [
  "# Epic",
  "## Operating Learnings",
  "- L-1 | a relaunch asks to see the result | the row he reviews carries the result | E907-S3 | confirmed 2026-11-13",
  "  - check: number · `echo 0` · expect <= 0 · passing since 2026-12-03",
  "  - before: 2026-11-13 · the clip sat on a sibling row · https://example.com/a",
  "  - after: 2026-12-03 · 0 such cards since · https://example.com/b",
  "- L-2 (2026-12-01, his words): ask once, never twice",
  "None yet: a placeholder line is not a learning.",
  "## Issue Ledger",
  "- L-9 | not in the section | x | y | confirmed 2026-01-01",
].join("\n");

describe("an objective's own learnings", () => {
  it("reads both line shapes of a spine's Operating Learnings, with their proof", () => {
    const l = parseSpineLearnings(spine, "infra docs/spines/e.md");
    expect(l.map((x) => x.text)).toEqual(["L-1: when a relaunch asks to see the result, the row he reviews carries the result", "L-2: ask once, never twice"]);
    expect(l[0].at).toBe("2026-11-13");
    expect(l[0].check?.state).toBe("passing");
    expect(l[0].before?.what).toBe("the clip sat on a sibling row");
    expect(l[0].after?.link).toBe("https://example.com/b");
    expect(l[1].at).toBe("2026-12-01");
  });

  it("reads the written Learnings chapter with its date and row", () => {
    const l = parseChapterSummary("Rewritten 2026-12-09T20:20Z by run_1 for E907-S4\n- Check a summary against real data.\n");
    expect(l).toEqual([{ at: "2026-12-09", text: "Check a summary against real data.", from: "its Learnings chapter, E907-S4" }]);
  });

  it("puts the objective's chapter first on its tab, newest first, from every source once", () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "own-"));
    fs.writeFileSync(path.join(d, "e.md"), spine);
    fs.writeFileSync(path.join(d, "s.md"), "Rewritten 2026-12-09T20:20Z by run_x for E907-S5\n- Summary line.\n");
    const own = ownLearnings("This objective: Kernel", [
      { repo: "infra", file: "s.md", abs: path.join(d, "s.md"), kind: "summary" },
      { repo: "infra", file: "e.md", abs: path.join(d, "e.md"), kind: "spine" },
      { repo: "infra", file: "e.md", abs: path.join(d, "e.md"), kind: "spine" },
      { repo: "gone", file: "x.md", abs: path.join(d, "missing.md"), kind: "spine" },
    ]);
    expect(own?.lines.map((x) => x.text)).toEqual(["L-2: ask once, never twice", "L-1: when a relaunch asks to see the result, the row he reviews carries the result", "Summary line."]);
    const tab = wheelLearnings("kernel", [], d, own);
    expect(tab.agents[0]).toMatchObject({ agent: "own", kind: "own", onWheel: true, name: "This objective: Kernel" });
    expect(tab.lines).toBe(3);
    expect(ownLearnings("none", [])).toBeUndefined();
  });
});
