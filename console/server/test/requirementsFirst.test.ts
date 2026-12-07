import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { mountTreeAdd, type Held } from "../src/status/add.js";
import { addRequirement, enrichRequirement, quoteRequirement, requirementLine, saidAgainStatus } from "../src/status/requirements.js";
import type { SpineWriter } from "../src/inbox/spineWrite.js";

/**
 * The owner's words of 7 Dec: "I'm not expecting you to create new tickets for the same thing. I'm expecting
 * you to enrich the context". Every point is sorted against the requirements table first: an existing requirement
 * gets his words (the row red, its plan reread) and its open ticket the work; a new one is a red row with no plan.
 */
const BLUEPRINT = `# The one blueprint

## Requirements: what must be true, each with its plan

**Scope of this table:** the engine every product runs on.

| | Requirement | Status today (7 Dec) | Plan in this blueprint |
|---|---|---|---|
| R3 | A request that is the same as an open ticket updates that ticket | amber: built today | Your inbox and your press |
| R14 | Every request is sorted first: new or existing requirement | red: sorted against tickets | Requirements, this section |

## Next section

text
`;

const LEDGER_JSON = `${JSON.stringify({ rule: "per requirement", requirements: { R14: { tickets: ["E909-S1"], pages: [], quotes: ["ch_1abcdef0"], compactedAt: "" } } }, null, 2)}\n`;

const SPINE = `# EPIC-909: Demo

## Current State

Status: active

## Issue Ledger

| Issue | Role | Owner / Assignment | Title | Status | Depends On | PR/Branch | Base | Latest Evidence | Last Verified | Next Action |
|---|---|---|---|---|---|---|---|---|---|---|
| E909-S1 | Ticket worker | worker | Sort first Req: R14 | ready | none | none | main | none | 2026-12-07 | go |

## Decisions

| Date | Outcome | Decision / Attempt | Durable Summary | Evidence | Revisit When |
|---|---|---|---|---|---|
| 2026-10-20 | accepted | x | y | z | never |
`;

describe("the requirements table edits", () => {
  it("an existing requirement turns red with his words' id, its old status kept", () => {
    const e = enrichRequirement(BLUEPRINT, "R3", { date: "2026-12-07", said: "ch_9abcdef0" });
    expect("text" in e && e.text).toContain("| R3 | A request that is the same as an open ticket updates that ticket | red (said again 2026-12-07, ch_9abcdef0): built today | Your inbox and your press |");
  });

  it("said again twice keeps one said-again mark; every quote id is kept beside the table", () => {
    const one = enrichRequirement(BLUEPRINT, "R14", { date: "2026-12-07", said: "ch_2" }) as { text: string };
    const two = enrichRequirement(one.text, "R14", { date: "2026-12-08", said: "vn_3" }) as { text: string };
    expect(two.text).toContain("| R14 | Every request is sorted first: new or existing requirement | red (said again 2026-12-08, vn_3): sorted against tickets | Requirements, this section |");
    const j1 = quoteRequirement(LEDGER_JSON, "R14", "ch_2abcdef0") as { text: string };
    const j2 = quoteRequirement(j1.text, "R14", "vn_3abcdef0") as { text: string };
    expect(JSON.parse(j2.text).requirements.R14.quotes).toEqual(["ch_1abcdef0", "ch_2abcdef0", "vn_3abcdef0"]);
    expect(quoteRequirement(j2.text, "R14", "vn_3abcdef0")).toEqual({ skip: "R14 already keeps vn_3abcdef0" });
    expect(quoteRequirement(j2.text, "R14", "his words 2026-12-07")).toEqual({ skip: "his words 2026-12-07 is not a quote id" });
    expect(JSON.parse((quoteRequirement(j2.text, "R15", "ch_5abcdef0") as { text: string }).text).requirements.R15).toEqual({ tickets: [], pages: [], quotes: ["ch_5abcdef0"], compactedAt: "" });
    expect(saidAgainStatus("green: all good", "2026-12-07", "ch_1")).toBe("red (said again 2026-12-07, ch_1): all good");
  });

  it("a new requirement is a red row with no plan at the end of the table, never past it", () => {
    const e = addRequirement(BLUEPRINT, { id: "R15", title: "Cards say which requirement they serve", date: "2026-12-07" });
    expect("text" in e && e.text).toContain("| R14 | Every request is sorted first: new or existing requirement | red: sorted against tickets | Requirements, this section |\n| R15 | Cards say which requirement they serve | red: new 2026-12-07, no plan | no plan |\n\n## Next section");
    // the id the sort gave is taken: the next free one
    expect((addRequirement(BLUEPRINT, { id: "R14", title: "Something else", date: "2026-12-07" }) as { id: string }).id).toBe("R15");
  });

  it("a file with no table or no such row is skipped", () => {
    expect(enrichRequirement("# nothing\n", "R1", { date: "d", said: "s" })).toEqual({ skip: "the file has no Requirements table" });
    expect(enrichRequirement(BLUEPRINT, "R99", { date: "d", said: "s" })).toEqual({ skip: "the Requirements table has no R99" });
  });

  it("the ticket's line names its requirement", () => {
    expect(requirementLine({ verdict: "existing", id: "R3", plan: "Your inbox and your press" })).toBe("Req: R3, plan: Your inbox and your press");
    expect(requirementLine({ verdict: "new", id: "R15" })).toBe("Req: R15, new, no plan yet: this ticket writes the plan first");
    expect(requirementLine({ verdict: "existing", id: "R4", plan: "no plan" })).toBe("Req: R4, new, no plan yet: this ticket writes the plan first");
  });
});

function mount(held: Held) {
  const files: Record<string, string> = { "docs/spines/epic.md": SPINE, "docs/blueprint/README.md": BLUEPRINT, "docs/blueprint/requirements.json": LEDGER_JSON };
  const commits: { path: string; msg: string }[] = [];
  const spine = {
    edit: async (i: { path: string; edit: (t: string, d: string) => { text: string; msg: string; body: string } | { skip: string } }) => {
      const out = i.edit(files[i.path], "2026-12-07");
      if ("skip" in out) return { status: "skipped" as const, reason: out.skip };
      files[i.path] = out.text;
      commits.push({ path: i.path, msg: out.msg });
      return { status: "written" as const, sha: "abc1234" };
    },
  } as unknown as SpineWriter;
  const m = { id: "ms_1", title: "Demo", repo: "demo", path: "docs/spines/epic.md", owner: "", paused: false } as never;
  const api = new Hono();
  const SAID = "stop opening new tickets for what I already said, enrich the context";
  mountTreeAdd(api, {
    store: { getMilestone: () => m } as never,
    spine,
    locate: async () => ({ repoDir: "/r", rel: "docs/spines/epic.md" }),
    treePaths: async () => new Set(),
    invalidate: () => undefined,
    deskAsk: async (chat) => (SAID.includes(chat) ? { text: SAID, at: "2026-12-07T21:02:00Z", request: "ch_7abcdef0" } : "not his"),
    wake: async () => ({ runId: "run_dm" }),
    wakeWaitMs: 50,
    held: async () => held,
  });
  const add = async (body: unknown) =>
    (await api.request("/milestones/ms_1/tree/add", { method: "POST", headers: { "content-type": "application/json", "x-console-run": "team-desk" }, body: JSON.stringify(body) })).json();
  return { add, files, commits, said: SAID };
}

describe("the filing sorts against the requirements first", () => {
  it("an existing requirement gets his words and its open ticket the work: no new ticket", async () => {
    const t = mount({ held: "E909-S1", file: "r/docs/spines/epic.md", why: "the one open ticket of requirement R14", top: ["E909-S1"], requirement: { verdict: "existing", id: "R14", file: "r/docs/blueprint/README.md", plan: "Requirements, this section", open: ["E909-S1"] } });
    const r = await t.add({ kind: "row", title: "Enrich, never a new ticket", chat: "enrich the context" });
    expect(r).toMatchObject({ placed: "E909-S1", requirement: { verdict: "existing", id: "R14", written: true } });
    expect(t.files["docs/blueprint/README.md"]).toContain("| R14 | Every request is sorted first: new or existing requirement | red (said again 2026-12-07, ch_7abcdef0): sorted against tickets | Requirements, this section |");
    expect(JSON.parse(t.files["docs/blueprint/requirements.json"]).requirements.R14.quotes).toEqual(["ch_1abcdef0", "ch_7abcdef0"]);
    expect(t.files["docs/spines/epic.md"]).not.toContain("E909-S2");
    expect(t.commits.map((c) => c.path)).toEqual(["docs/blueprint/README.md", "docs/blueprint/requirements.json", "docs/spines/epic.md"]);
  });

  it("a new requirement is a red row with no plan, and the new ticket names it", async () => {
    const t = mount({ held: null, why: "no ticket", top: [], requirement: { verdict: "new", id: "R15", file: "r/docs/blueprint/README.md", plan: "no plan" } });
    const r = await t.add({ kind: "row", title: "Cards say which requirement they serve", chat: "enrich the context" });
    expect(r).toMatchObject({ id: "E909-S2", requirement: { verdict: "new", id: "R15", written: true } });
    expect(t.files["docs/blueprint/README.md"]).toContain("| R15 | Cards say which requirement they serve | red: new 2026-12-07, no plan | no plan |");
    expect(JSON.parse(t.files["docs/blueprint/requirements.json"]).requirements.R15.quotes).toEqual(["ch_7abcdef0"]);
    expect(t.files["docs/spines/epic.md"]).toMatch(/\| E909-S2 \| .*Cards say which requirement they serve: Req: R15, new, no plan yet: this ticket writes the plan first/);
  });

  it("a point outside the table writes no requirement and files as before", async () => {
    const t = mount({ held: null, why: "no ticket", top: [], requirement: { verdict: "outside", file: "r/docs/blueprint/README.md" } });
    const r = await t.add({ kind: "row", title: "A phone in Milan", chat: "enrich the context" });
    expect(r).toMatchObject({ id: "E909-S2", requirement: { verdict: "outside" } });
    expect(t.files["docs/blueprint/README.md"]).toBe(BLUEPRINT);
  });
});
