import { describe, expect, it } from "vitest";
import { companyRules } from "../src/cycle/agentContext.js";
import { WORKER_FINISH_RULE, WORKER_TIER_RULE, workerBriefRules } from "../src/cycle/prompts.js";
import { protocolRules, workerMessage } from "../src/cycle/workerLaunch.js";
import { FINISH_THE_JOB_RULE, REPO_IS_SOURCE_RULE, STEPS_PAGE_RULE, VISUAL_FIRST_RULE } from "../src/inbox/asks.js";

const count = (m: string, s: string) => m.split(s).length - 1;

/** a worker brief carries each rule once; the context built by code's company rules are not pasted again. */
describe("a worker brief carries each rule once", () => {
  it("the repo-is-the-source rule is company rule 2, not pasted again; visual first is one pointer to its whole text", () => {
    expect(companyRules()[1]).toMatch(/The repo is the only source: decisions and state go into the spine/);
    expect(companyRules()[4]).toMatch(/the answer in one line, then a picture, prose last/);
    const m = workerMessage({ base: "http://c", runId: "run_1", parentRunId: "run_0", ticket: "E907-S3", brief: "TEST do it." });
    expect(m).not.toContain(REPO_IS_SOURCE_RULE);
    expect(m).not.toContain(VISUAL_FIRST_RULE);
    expect(m).toContain("http://c/api/wake-rules?part=pages");
    for (const r of [WORKER_FINISH_RULE, WORKER_TIER_RULE, FINISH_THE_JOB_RULE, STEPS_PAGE_RULE]) expect(count(m, r)).toBe(1);
  });

  it("a brief that already pasted the served worker rules gets none of them twice", () => {
    const brief = `TEST brief\n${workerBriefRules().join("\n")}`;
    const m = workerMessage({ base: "http://c", runId: "run_1", parentRunId: "run_0", ticket: "E907-S3", brief });
    for (const r of [WORKER_FINISH_RULE, WORKER_TIER_RULE, FINISH_THE_JOB_RULE, STEPS_PAGE_RULE, VISUAL_FIRST_RULE]) expect(count(m, r)).toBe(1);
    expect(m).not.toContain("/api/wake-rules?part=pages");
    expect(protocolRules(brief, "http://c")).toEqual([]);
  });

  it("the cut is measured: a plain brief's protocol rules fall by the two rules context covers", () => {
    const old = [WORKER_FINISH_RULE, REPO_IS_SOURCE_RULE, WORKER_TIER_RULE, FINISH_THE_JOB_RULE, STEPS_PAGE_RULE, VISUAL_FIRST_RULE].join("\n").length;
    const now = protocolRules("TEST", "http://127.0.0.1:18750").join("\n").length;
    expect(old - now).toBeGreaterThan(REPO_IS_SOURCE_RULE.length + VISUAL_FIRST_RULE.length - 200);
  });
});
