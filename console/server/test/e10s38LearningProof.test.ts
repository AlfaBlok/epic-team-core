import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isProven, parseLearnings, parseRootLearnings, wheelLearnings } from "../src/learnings.js";

// The owner's note e-25438b: "When we say that something can learn ... we have this evidence ... Before and
// after, and then the thing has learned." Each learning carries its check and its before and after under it.
const chapter = [
  "- 2026-12-03 · Take the next free row code from the pulled ledger · from E907-S3",
  "  - check: number · `git grep x | wc -l` · expect <= 0 · passing since 2026-12-03T12:00Z",
  "  - before: 2026-12-02 · E907-S4 was given to two rows · https://x/1",
  "  - after: 2026-12-03 · no code given twice since · https://x/2",
  "- 2026-12-03 · Name the other row in each brief · from E907-S5",
  "  - before: 2026-12-03 · E907-S5 and E907-S6 both changed the wake prompt",
].join("\n");

describe("a learning's proof", () => {
  it("reads the check, the before and the after under its line", () => {
    const [a, b] = parseLearnings(chapter);
    expect(a.check).toEqual({ kind: "number", cmd: "git grep x | wc -l", expect: "<= 0", state: "passing", since: "2026-12-03T12:00Z" });
    expect(a.before).toEqual({ at: "2026-12-02", what: "E907-S4 was given to two rows", link: "https://x/1" });
    expect(isProven(a)).toBe(true);
    expect(b.check).toBeUndefined();
    expect(b.before?.what).toBe("E907-S5 and E907-S6 both changed the wake prompt");
    expect(isProven(b)).toBe(false);
  });

  it("reads the root spine's Operating Learnings as one more chapter, with their proof", () => {
    const root = "## Operating Learnings\n**Always**\n- L-99 (2026-11-20): One in, one out.\n  - check: rule · `python3 scripts/one_in_one_out.py` · passing since 2026-12-03T11:50Z\n  - before: 2026-11-20 · 0 of 13,711 commits carried the trailer\n  - after: 2026-12-03 · 483 since\n- L-98 (2026-11-20; merges L-34): Done means seen.\n## Waiting on\n- L-1 (2026-10-13): not here\n";
    const ls = parseRootLearnings(root);
    expect(ls.map((l) => l.text)).toEqual(["L-99: One in, one out.", "L-98: Done means seen."]);
    expect(isProven(ls[0])).toBe(true);
    expect(ls[1].check).toBeUndefined();
  });

  it("the Learnings tab counts the passing and the proven, the root chapter last", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "proof-"));
    const dir = path.join(home, "docs/learnings/agents");
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(path.join(home, "docs/spines"), { recursive: true });
    fs.writeFileSync(path.join(dir, "delivery-manager.md"), `# Learnings\n\n## Learnings\n${chapter}\n`);
    fs.writeFileSync(path.join(home, "docs/spines/root.md"), "## Operating Learnings\n- L-99 (2026-11-20): One in, one out.\n");
    const v = wheelLearnings("one-engine", [{ agent: "delivery-manager", name: "Delivery Manager", kind: "persona" }], dir);
    expect(v.agents.map((a) => a.agent)).toEqual(["delivery-manager", "root"]);
    expect([v.lines, v.passing, v.proven]).toEqual([3, 1, 1]);
  });
});
