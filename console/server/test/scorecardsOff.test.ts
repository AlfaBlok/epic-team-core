import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTreeOff, runOffOrHere } from "../src/adapters/treeOff.js";
import { buildScorecards, createSpineFileReader, createWorkFinder, spineSignature } from "../src/scorecards.js";
import { resolveRepo } from "../src/adapters/repos.js";
import { scorecardsJob, type ScorecardsDone, type ScorecardsJob } from "../src/scorecardsOff.js";
import { objectiveCardText } from "../src/objectivesStore.js";
import { seedObjectives } from "./helpers/objectivesSeed.js";

// the objectives scorecards are built on the tree worker thread (3.0 s per 5 min on production's main thread).
// The worker must give exactly the scorecards the old inline build gave, and the files it read for the change check;
// with no worker, or a failed one, the same build runs inline.

const LEDGER = (rows: string[]) => `## Issue Ledger\n\n| ID | Owner | Assignment | Task | Status | Next |\n|---|---|---|---|---|---|\n${rows.join("\n")}\n`;
const EPIC1 = `# EPIC-901: Launch\nParent spine: none\n\n## Done means\n\n- [x] E901-1 Site is up\n- [ ] E901-2 First customer pays\n\n## Children\n\n- [EPIC-902: Testers](epic-2.md)\n\n## Waiting on\n\n- [ask E901-A3: decide @the owner] Which price?\n\n${LEDGER([
  "| E901-S1 | worker | run | Build the page: more words | ready | x |",
  "| E901-S2 | worker | run | Fix the login | active (iteration 2) | x |",
  "| E901-S4 | worker | run | Wait for keys | blocked on E901-A3 | x |",
])}`;
const EPIC2 = `# EPIC-902: Testers\nParent spine: [EPIC-901](epic-1.md)\n\n## Done means\n\n- [ ] E902-1 Five testers\n\n${LEDGER(["| E902-S1 | worker | run | Call for testers | review | x |", "| E902-S2 | worker | run | Reddit post | ready | x |"])}`;
const CARD = JSON.stringify({
  objective: "Customers pay",
  keyResults: [
    { label: "Site is up", doneMeans: "E901-1", work: ["E901-S1"] },
    { label: "Testers apply", value: "0 of 5", colour: "red", work: ["E902-S2", "EPIC-902", "E901-A3"] },
  ],
});

const pursuit = {
  id: "launch",
  name: "App: Launch",
  greenWhen: "A customer pays.",
  state: "amber" as const,
  greens: 1,
  total: 2,
  lines: [{ label: "Site answers", state: "green" as const, value: "200" }],
  totems: [],
  motion: "moving" as const,
  rank: 1,
  parked: false,
  epics: [{ repo: "app", path: "docs/spines/epic-1.md", milestoneId: "ms_1" }],
  milestones: [{ id: "ms_1", title: "App", via: "own" as const, teams: [{ persona: "Builder", enabled: true, pace: "every 60 min", paceNow: "every 30 min" }] }],
};

let reposRoot: string;
let home: string;
const write = (rel: string, text: string) => {
  const f = path.join(reposRoot, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};
const prevIndex = process.env.TICKET_INDEX_DB;
beforeAll(() => {
  reposRoot = fs.mkdtempSync(path.join(os.tmpdir(), "console-scorecards-off-"));
  // no ticket index on either thread: both parse the spines themselves
  process.env.TICKET_INDEX_DB = path.join(reposRoot, "no-index.db");
  write("app/.git/config", `[remote "origin"]\n\turl = https://github.com/Acme/app.git\n`);
  write("app/docs/spines/epic-1.md", EPIC1);
  write("app/docs/spines/epic-2.md", EPIC2);
  home = path.join(reposRoot, "app");
  seedObjectives(home, [{ id: "launch", name: "App: Launch", greenWhen: "A customer pays." }], { launch: JSON.parse(CARD) });
});
const off = createTreeOff(new URL("./treeWorkerTestIndex-dev.mjs", import.meta.url), () => {});
afterAll(() => {
  off.close();
  fs.rmSync(reposRoot, { recursive: true, force: true });
  if (prevIndex === undefined) delete process.env.TICKET_INDEX_DB;
  else process.env.TICKET_INDEX_DB = prevIndex;
});

/** the main thread's build before it moved to the worker (app.ts scorecardsNow) */
const oldInline = (job: ScorecardsJob) => {
  const dirOf = (name: string) => resolveRepo(job.reposRoot, name)?.path;
  const spine = createSpineFileReader(dirOf);
  const file = (id: string) => objectiveCardText(job.homeDir, id);
  return { body: buildScorecards(job.body, spine, { file, work: createWorkFinder(dirOf, spine), homeRepo: job.homeRepo }), files: spine.files() };
};
const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v));
// key results read live are stamped with the build's time
const unstamped = (v: unknown) => JSON.parse(JSON.stringify(v).replace(/"measuredAt":"[^"]*"/g, '"measuredAt":"x"'));

describe("scorecards off the main thread", () => {
  const job = (): ScorecardsJob => ({ body: { pursuits: [pursuit], staleDays: 3 } as never, reposRoot, homeDir: home, homeRepo: "app" });

  it("the worker builds the same scorecards and reads the same files as the inline build", async () => {
    const inline = oldInline(job());
    expect(inline.body.nodes.length).toBe(1);
    expect(inline.body.nodes[0].keyResults?.length).toBe(2);
    expect(inline.files.length).toBeGreaterThanOrEqual(2);
    const viaWorker = await off.runOff<ScorecardsDone>("scorecards", job());
    expect(off.stats().runs).toBe(1);
    expect(unstamped(viaWorker.body)).toEqual(unstamped(plain(inline.body)));
    expect([...viaWorker.files].sort()).toEqual([...inline.files].sort());
    // the main thread's change check stats the files the worker read
    expect(spineSignature(viaWorker.files)).toBe(spineSignature(inline.files));
    // the job's inline run (the fallback) gives the same answer too
    expect(unstamped(scorecardsJob(job()).body)).toEqual(unstamped(plain(inline.body)));
  }, 60_000);

  it("a changed spine shows in the next worker build (its readers keep files by mtime)", async () => {
    await off.runOff<ScorecardsDone>("scorecards", job());
    const before = spineSignature(oldInline(job()).files);
    const t = new Date(Date.now() + 5_000);
    write("app/docs/spines/epic-2.md", EPIC2.replace("| E902-S2 | worker | run | Reddit post | ready | x |", "| E902-S2 | worker | run | Reddit post | done | x |"));
    fs.utimesSync(path.join(home, "docs/spines/epic-2.md"), t, t);
    // the work finder keeps a repo's listing for 1 s (as it did on the main thread)
    await new Promise((r) => setTimeout(r, 1_100));
    const viaWorker = await off.runOff<ScorecardsDone>("scorecards", job());
    expect(spineSignature(viaWorker.files)).not.toBe(before);
    expect(unstamped(viaWorker.body)).toEqual(unstamped(plain(oldInline(job()).body)));
  }, 60_000);

  it("runs inline when there is no worker, and when the worker fails", async () => {
    const inline = oldInline(job());
    const none = createTreeOff(undefined, () => {});
    const got = await runOffOrHere<ScorecardsDone>("scorecards", job(), none);
    expect(unstamped(got.body)).toEqual(unstamped(plain(inline.body)));
    const logs: string[] = [];
    const failing = { ...none, available: () => true, runOff: () => Promise.reject(new Error("tree worker: exited (1)")) };
    const fell = await runOffOrHere<ScorecardsDone>("scorecards", job(), failing, (m) => logs.push(m));
    expect(unstamped(fell.body)).toEqual(unstamped(plain(inline.body)));
    expect(logs[0]).toMatch(/scorecards failed .* ran it on the main thread/);
  });
});
