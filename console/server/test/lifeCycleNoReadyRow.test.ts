import { describe, expect, it } from "vitest";
import { createIdleWatch, objectivesSection, stalledEnding, wheelVerdict, LIFE_CYCLE_LINE } from "../src/cycle/wheelIdle.js";
import { buildWakePrompt, deliverySection } from "../src/wakePrompt.js";
import type { ScorecardNode, SpineInfo } from "../src/scorecards.js";
import type { Assignment, Milestone, Persona } from "../src/store.js";

/**
 * The owner 16 Dec (vn_3627a3cf): "Can you have a clear way for these guys to wake up, ask sensible questions,
 * and take action? I think we already had this life cycle, but ... it never works. It hasn't worked a single time."
 *
 * The night of 16 Dec, replayed: from 02:00 to 08:40 the Kernel's Delivery Manager woke about ten times. No row of EPIC-907
 * was ready; five finished cards waited in his review, three rows waited on timed checks, two workers ran on rows that
 * hang under no key result. Every wake read "red with nothing moving it: 0" and stopped. With the life cycle, each key
 * result not green with no worker and no open ask is stalled: the wake is told to build its next step and start its
 * worker (or ask once), and a wake that ends monitoring anyway is flagged.
 */

const spine = "app:docs/spines/epic-907-kernel.md";
const info: SpineInfo = {
  repo: "app",
  path: "docs/spines/epic-907-kernel.md",
  doneMeans: { done: 0, total: 1 },
  boxes: [],
  codes: ["E907-S79", "E907-S81", "E907-S82", "E907-S88", "E907-S89", "E907-S91", "E907-S92", "E907-S93", "E907-S102", "E907-S103"],
  queue: [],
  review: ["E907-S88", "E907-S89", "E907-S91", "E907-S92", "E907-S93"],
};
const t = (code: string, status: string) => ({ code, repo: "app", kind: "ticket" as const, status });
const kernel = (): ScorecardNode => ({
  id: "kernel",
  kind: "pursuit",
  name: "Kernel",
  headline: "Kernel: Get Epic Kernel to stabilize",
  rank: 1,
  milestoneId: "ms_kernel",
  greens: 1,
  total: 5,
  spines: [spine],
  children: [],
  rows: [],
  owner: "Delivery Manager",
  keyResults: [
    { label: "The blueprint refactor is complete", state: "red", value: "6 of 7", kind: "key-result", work: [t("E907-S79", "waiting (until 2026-12-16T14:30Z)"), t("E907-S81", "monitoring (until 2026-12-16T14:00Z)")] },
    { label: "The core engine is stabilized", state: "unknown", value: "I don't know", kind: "key-result", work: [t("E907-S82", "monitoring (until 2026-12-16T20:30Z)")] },
    { label: "Everything the blueprint says runs live", state: "red", value: "21", kind: "key-result", work: [t("E907-S89", "review (card)"), t("E907-S91", "review (card)"), t("E907-S92", "review (card)"), t("E907-S93", "review (card)")] },
    { label: "The entire list of objectives makes sense", state: "green", value: "your yes", kind: "key-result", work: [] },
    { label: "We are running every product in one engine", state: "amber", value: "2 of 5", kind: "key-result", work: [t("E907-S88", "review (card)")] },
  ],
});
// two workers ran all night, on rows that hang under no key result
const night = { node: kernel(), spineInfo: { [spine]: info }, claims: [{ ticket: "E907-S102", repo: "app" }, { ticket: "E907-S103", repo: "app" }], asks: [], repo: "acme/app" };

describe("last night replayed: no ready row, key results red, cards waiting on him", () => {
  it("the objective is stalled, not 'moving': cards in his review and timed checks never count", () => {
    const v = wheelVerdict(night);
    expect(v.idle).toBe(true);
    expect(v.reason).toMatch(/^stalled: 4 key results not green with no worker and no open ask/);
    expect(v.life?.map((k) => [k.n, k.step])).toEqual([[0, "stalled"], [1, "stalled"], [2, "stalled"], [4, "stalled"]]);
    expect(v.life?.[2].waiting).toEqual(["E907-S89 review", "E907-S91 review", "E907-S92 review", "E907-S93 review"]);
    expect(v.life?.[0].waiting).toEqual(["E907-S79 waiting", "E907-S81 monitoring"]);
  });

  it("the wake is told to build each stalled key result's next step and start its worker this wake", () => {
    const s = objectivesSection([wheelVerdict(night)])!;
    expect(s).toContain(LIFE_CYCLE_LINE);
    expect(s).toMatch(/No ready row is never a reason to stop/);
    for (const n of [0, 1, 2, 4]) expect(s).toContain(`kr_orphans.py write kernel ${n} --by <run id>`);
    expect(s).not.toContain("kernel 3 --by"); // the green one
    expect(s).toMatch(/His answer needed and not asked: one coded ask/);
  });

  it("the Kernel's scoped Delivery Manager gets the life cycle: it builds, never waits a day for the Objective manager", () => {
    const d = deliverySection("kernel", { name: "Kernel", epics: ["app: docs/spines/epic-907-kernel.md"] });
    expect(d).toMatch(/STALLED \(not green, no worker, no open ask\) moves in THIS wake/);
    expect(d).toMatch(/write its next step with `kr_orphans.py write`[\s\S]*start its worker now/);
    expect(d).not.toMatch(/a plan ticket yourself/);
    const persona = { id: "pe_dm", name: "Delivery Manager", remit: "Deliver the objective.", skills: [], mayWrite: true } as unknown as Persona;
    const m = { id: "ms_kernel", title: "Kernel", repo: "acme/app", path: "docs/spines/root.md" } as unknown as Milestone;
    const a = { id: "as_k", objective: "kernel", managerOn: true, writeEnabled: true, writeScope: "the writes your remit requires" } as unknown as Assignment & { managerOn: boolean };
    const prompt = buildWakePrompt(persona, m, a);
    expect(prompt).toMatch(/0\. First, before alerts[\s\S]*kr_orphans\.py --objective kernel/);
  });

  it("forMilestone with the objective gives only its own section", async () => {
    const w = createIdleWatch({
      scorecards: async () => ({ nodes: [kernel(), { ...kernel(), id: "other", milestoneId: "ms_kernel" }], spineInfo: { [spine]: info } }),
      claims: () => night.claims.map((c) => ({ ...c, milestoneId: "ms_kernel" })) as never,
      waiting: async () => [],
      milestoneRepo: () => "acme/app",
    });
    const one = await w.forMilestone("ms_kernel", "kernel");
    expect(one.idle).toEqual(["kernel"]);
    expect(one.section).not.toContain("[objective other]");
    expect((await w.verdictOf("kernel"))?.idle).toBe(true);
  });

  it("a wake that ends monitoring with them still stalled is flagged; once it started a worker on each, it is not", () => {
    const note = stalledEnding("monitoring", wheelVerdict(night));
    expect(note).toMatch(/^\[console: stalled: 4 key results of kernel still have no worker and no open ask after this wake/);
    // the first live wake after the fix (16 Dec 09:47Z) asked once, started no worker and said progressed: flagged too
    expect(stalledEnding("progressed", wheelVerdict(night))).toMatch(/still have no worker and no open ask after this wake/);
    expect(stalledEnding("progressed", wheelVerdict(night), 1)).toBeUndefined();
    // the fix in action: the wake wrote a row under each stalled key result (kr_orphans write) and started its worker
    const node = kernel();
    const started = ["E907-S104", "E907-S105", "E907-S106", "E907-S107"];
    [0, 1, 2, 4].forEach((n, i) => node.keyResults![n].work!.push(t(started[i], "active")));
    const after = wheelVerdict({ ...night, node, claims: [...night.claims, ...started.map((ticket) => ({ ticket, repo: "app" }))] });
    expect(after.idle).toBe(false);
    expect(after.life?.every((k) => k.step === "moving")).toBe(true);
    expect(stalledEnding("monitoring", after)).toBeUndefined();
  });

  it("a step that needs his answer, asked once, is not stalled", () => {
    const node = kernel();
    node.keyResults = [{ label: "His pick", state: "red", value: "0", kind: "key-result", work: [t("E907-S89", "review"), { code: "E907-A14", repo: "app", kind: "unknown" }] }];
    const v = wheelVerdict({ ...night, node, spineInfo: { [spine]: { ...info, codes: [...info.codes, "E907-A14"] } }, asks: [{ source: "ask", state: "open", code: "E907-A14", repo: "app" }] });
    expect(v).toMatchObject({ idle: false, asks: ["E907-A14"] });
    expect(v.life?.[0].step).toBe("asked");
  });
});
