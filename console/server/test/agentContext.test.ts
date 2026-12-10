import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BUILT_BY_CODE, COMPANY_HEAD, DEPARTMENT_HEAD, QUESTION_HEAD, TICKET_HEAD, builtByCode, objectiveOfRowOrParent, questionOf } from "../src/cycle/agentContext.js";
import { OBJECTIVE_INDEX_HEAD } from "../src/cycle/ticketContext.js";
import { workerMessage } from "../src/cycle/workerLaunch.js";
import { homeRepo } from "../src/identity.js";

// Blueprint step 3: context built by code, and agents start only through it. Each test was shown red first.

/** a reposRoot with the home repo (its index map and one index) and a row's spine with a follow-up row. */
function world(): { root: string; repoDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ac-"));
  const home = path.join(root, homeRepo());
  fs.mkdirSync(path.join(home, "docs/objective-index"), { recursive: true });
  fs.mkdirSync(path.join(home, "docs/spines"), { recursive: true });
  fs.mkdirSync(path.join(home, "docs/cards"), { recursive: true });
  fs.writeFileSync(path.join(home, "docs/objective-index/map.json"), JSON.stringify({ rows: { [`${homeRepo()}:T9-S1`]: "one-engine" }, prefixes: {}, repos: {} }));
  fs.writeFileSync(path.join(home, "docs/objective-index/one-engine.md"), `# ${OBJECTIVE_INDEX_HEAD}: TEST one engine\n\nKey results: TEST replay 33 of 70.\n`);
  fs.writeFileSync(
    path.join(home, "docs/spines/epic-t9.md"),
    [
      "| Issue | Role | Owner / Assignment | Title | Status | Depends On | PR/Branch | Base | Latest Evidence | Last Verified | Next Action |",
      "|---|---|---|---|---|---|---|---|---|---|---|",
      "| T9-S1 | Ticket worker | run_a | TEST step 2 | done | none | main | main | x | 2026-12-10 | x |",
      "| T9-S2 | Ticket worker | unassigned | TEST step 3, follow-up of T9-S1 | ready | T9-S1 | none | main | Sam started it | 2026-12-10 | worker |",
      "| T9-S3 | Ticket worker | unassigned | TEST follow-up of the follow-up | ready | T9-S2 | none | main | x | 2026-12-10 | worker |",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(home, "docs/cards/T9-S1.md"),
    ["---", "row: T9-S1", `source: 'You, 9 Dec 23:50Z on the blueprint card: "Can we implement new blueprint then?"'`, "decision: 'Do we start step 3, context built by code? We recommend yes.'", "---", ""].join("\n"),
  );
  return { root, repoDir: home };
}

describe("blueprint step 3: context built by code", () => {
  it("a follow-up row not yet in the index map is on its parent's objective (a real run started with none)", () => {
    const { repoDir } = world();
    expect(objectiveOfRowOrParent(repoDir, "T9-S1")).toBe("one-engine");
    expect(objectiveOfRowOrParent(repoDir, "T9-S2")).toBe("one-engine");
    expect(objectiveOfRowOrParent(repoDir, "T9-S3")).toBe("one-engine");
    expect(objectiveOfRowOrParent(repoDir, "T9-S99")).toBeUndefined();
  });

  it("his question comes from the brief's own quote of him, else the card the row follows", () => {
    const { repoDir } = world();
    expect(questionOf(repoDir, "T9-S2", 'You are a worker.\nHis words: "TEST make the inbox calm"')).toContain("TEST make the inbox calm");
    const q = questionOf(repoDir, "T9-S2", "You are a worker. Sam closed a card and started this row as its follow-up.");
    expect(q).toContain("Can we implement new blueprint then?");
    expect(q).toContain("Do we start step 3");
  });

  it("a worker message opens with his question, then company rules, then the department, then the ticket, stamped as built by code", () => {
    const { repoDir } = world();
    const m = workerMessage({ base: "http://c", runId: "run_1", parentRunId: "run_0", ticket: "T9-S2", brief: "TEST hand-typed brief", repoDir });
    const at = (s: string) => m.indexOf(s);
    expect(m.startsWith(BUILT_BY_CODE)).toBe(true);
    expect(at(`## ${QUESTION_HEAD}`)).toBeGreaterThan(0);
    expect(at(`## ${QUESTION_HEAD}`)).toBeLessThan(at(`## ${COMPANY_HEAD}`));
    expect(at(`## ${COMPANY_HEAD}`)).toBeLessThan(at(`## ${DEPARTMENT_HEAD}`));
    expect(at(`## ${DEPARTMENT_HEAD}`)).toBeLessThan(at(`## ${TICKET_HEAD}`));
    expect(at("TEST replay 33 of 70")).toBeGreaterThan(at(`## ${DEPARTMENT_HEAD}`));
    // the hand-typed brief is the ticket's detail, never the first thing a worker reads
    expect(at("TEST hand-typed brief")).toBeGreaterThan(at(`## ${TICKET_HEAD}`));
    expect(builtByCode(m)).toEqual({ role: "worker", row: "T9-S2", objective: "one-engine" });
  });

  it("company rules are short and the same for every worker; a row with no objective says its department is empty", () => {
    const { repoDir } = world();
    const a = workerMessage({ base: "http://c", runId: "run_1", parentRunId: "run_0", ticket: "T9-S2", brief: "TEST a", repoDir });
    const b = workerMessage({ base: "http://c", runId: "run_2", parentRunId: "run_0", ticket: "T9-S99", brief: "TEST b", repoDir });
    const company = (m: string) => m.slice(m.indexOf(`## ${COMPANY_HEAD}`), m.indexOf(`## ${DEPARTMENT_HEAD}`));
    expect(company(a)).toBe(company(b));
    expect(company(a).length).toBeLessThan(1200);
    expect(b).toContain("No objective is known for T9-S99");
    expect(builtByCode(b)?.objective).toBe("none");
  });

  it("a message no code built carries no stamp, so the start path can refuse it", () => {
    expect(builtByCode("You are a Ticket worker on row T9-S2. TEST typed by a manager")).toBeUndefined();
  });
});
