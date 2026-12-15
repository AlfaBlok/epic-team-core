import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { createStore } from "../src/store.js";
import { createSpineWriter } from "../src/inbox/spineWrite.js";
import { createReview } from "../src/review/review.js";
import { STALE_ANSWER, staleWords } from "../src/inbox/stale.js";
import { makeRepo, spineText, web } from "./reviewFixture.js";

/**
 * E948-S324 (his words on his other desk, 15 Dec): "we need a button to close as Stale something that no
 * longer even relevant it is like a park with a sign that says Stale so new button stale". One tap closes a review card for
 * good, its row superseded with the word stale, nobody woken.
 */
describe("Stale on a review card", () => {
  let tmp: string;
  const savedEnv = { g: process.env.GIT_CONFIG_GLOBAL, s: process.env.GIT_CONFIG_SYSTEM };
  beforeEach(() => {
    process.env.GIT_CONFIG_GLOBAL = "/dev/null";
    process.env.GIT_CONFIG_SYSTEM = "/dev/null";
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "console-e48s324-"));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
    for (const [k, v] of [["GIT_CONFIG_GLOBAL", savedEnv.g], ["GIT_CONFIG_SYSTEM", savedEnv.s]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("the words, with or without his note", () => {
    expect(staleWords()).toBe(STALE_ANSWER);
    expect(staleWords("  launch moved ")).toBe("stale: no longer relevant. launch moved");
  });

  it("closes the row as stale, not done, and wakes nobody", async () => {
    const EPIC = "docs/spines/epic-40.md";
    const LIVE = "https://team.example/sidebar";
    const repo = makeRepo(tmp, "home_repo", {
      "docs/spines/root.md": "# EPIC: home_repo\n\nRoot spine: self\nIntegration policy: main-direct\n\n## Current State\n\nStatus: active\n",
      [EPIC]: spineText("PLAN-40", "Sidebar", [
        { id: "T40-S52", title: "The sidebar shows every project with its unread count", status: "review", evidence: `[sidebar](${LIVE})` },
        { id: "T40-S58", title: "An old launch banner was added to the sidebar", status: "review", evidence: `[sidebar](${LIVE})` },
      ]),
    });
    const db = openDb(path.join(tmp, "console.db"));
    const store = createStore(db);
    store.createMilestone({ title: "home_repo", repo: "home_repo", path: "docs/spines/root.md", owner: "", paused: false });
    const woke: string[] = [];
    const review = createReview(db, {
      store,
      reposRoot: tmp,
      writer: createSpineWriter(),
      cycle: { runNowRequest: async (_id: string, o: { instructions?: string }) => (woke.push(o.instructions ?? ""), { run: { id: "run_new" } }) },
      live: { fetch: web({ [LIVE]: 200 }).f, consoleHosts: [] },
    });
    await review.list({ wait: true });
    const s58 = (await review.list()).find((i) => i.ref === "T40-S58")!;
    const r = await review.deny(s58.id, "launch moved", { stale: true });
    expect("error" in r ? r : r.item).toMatchObject({ state: "denied" });
    const today = new Date().toISOString().slice(0, 10);
    expect(repo.rowLine(EPIC, "T40-S58")).toContain(`superseded (denied by Sam ${today}: stale: no longer relevant. launch moved`);
    expect(repo.rowLine(EPIC, "T40-S52")).toContain("| review |");
    expect(woke).toHaveLength(0);
    db.close();
  });
});
