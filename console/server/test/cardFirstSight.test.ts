import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { createStore } from "../src/store.js";
import { createReview, ownerSight } from "../src/review/review.js";
import { seenEpoch } from "../src/review/inboxSince.js";
import { makeRepo, spineText, web } from "./reviewFixture.js";

/**
 * (the owner, 7 Dec ~00:45Z, his phone card read "54 min in inbox": "This now shows and it says that it's been
 * one hour in the inbox. It's not true, man."): a card reads "new" until he first sees it, then counts from that sight.
 */
describe("a card's age counts from his first sight", () => {
  let tmp: string;
  const savedEnv = { g: process.env.GIT_CONFIG_GLOBAL, s: process.env.GIT_CONFIG_SYSTEM };
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "first-sight-"));
    process.env.GIT_CONFIG_GLOBAL = "/dev/null";
    process.env.GIT_CONFIG_SYSTEM = "/dev/null";
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
    for (const [k, v] of [["GIT_CONFIG_GLOBAL", savedEnv.g], ["GIT_CONFIG_SYSTEM", savedEnv.s]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("is new until he sees it, then counts from the first sight; a later sight does not move it", async () => {
    const LIVE = "https://team.example/sidebar";
    makeRepo(tmp, "home_repo", {
      "docs/spines/root.md": "# EPIC: home_repo\n\nRoot spine: self\nIntegration policy: main-direct\n\n## Current State\n\nStatus: active\n",
      "docs/spines/epic-40.md": spineText("PLAN-40", "Sidebar", [{ id: "T40-S52", title: "The sidebar shows every project", status: "review", evidence: `[sidebar](${LIVE})` }]),
    });
    const db = openDb(path.join(tmp, "console.db"));
    const store = createStore(db);
    store.createMilestone({ title: "home_repo", repo: "home_repo", path: "docs/spines/root.md", owner: "", paused: false });
    let clock = new Date("2026-12-07T01:00:00Z");
    const review = createReview(db, { store, reposRoot: tmp, now: () => clock, live: { fetch: web({ [LIVE]: 200 }).f, consoleHosts: [] } });
    await review.list({ wait: true });
    const before = (await review.list()).find((i) => i.ref === "T40-S52")!;
    expect(before.inboxAt).toBeTruthy();
    expect(before.unseen).toBe(true);
    expect(before.seenAt).toBeUndefined();

    clock = new Date("2026-12-07T01:54:00Z");
    expect(review.markSeen([before.id, "no-such-card"])).toEqual({ marked: 1 });
    clock = new Date("2026-12-07T02:30:00Z");
    expect(review.markSeen([before.id])).toEqual({ marked: 0 });
    const after = (await review.list()).find((i) => i.ref === "T40-S52")!;
    expect(after.unseen).toBeUndefined();
    expect(after.seenAt).toBe("2026-12-07T01:54:00.000Z");
  });

  it("a stay starts when the row went to review, or when a snooze he set ended", () => {
    expect(seenEpoch({ entered: "2026-12-07T00:00:00Z" })).toBe("2026-12-07T00:00:00.000Z");
    expect(seenEpoch({ entered: "2026-12-07T00:00:00Z", snoozeEnd: "2026-12-07T03:00Z", now: Date.parse("2026-12-07T04:00:00Z") })).toBe("2026-12-07T03:00:00.000Z");
    // a snooze still running does not start a stay yet
    expect(seenEpoch({ entered: "2026-12-07T00:00:00Z", snoozeEnd: "2026-12-07T03:00Z", now: Date.parse("2026-12-07T02:00:00Z") })).toBe("2026-12-07T00:00:00.000Z");
    expect(seenEpoch({})).toBeUndefined();
  });

  it("only his own login marks a sight: never a run, a headless browser or the host token", () => {
    const session = (role: "owner" | "member") => ({ mode: "on" as const, identity: { kind: "session" as const, tenant: "t", userId: "u", email: "e", name: "n", role } });
    expect(ownerSight(undefined, "Mozilla/5.0 (iPhone)", session("owner"))).toBe(true);
    expect(ownerSight(undefined, "Mozilla/5.0 (iPhone)", session("member" as never))).toBe(false);
    expect(ownerSight("run_1", "Mozilla/5.0", session("owner"))).toBe(false);
    expect(ownerSight(undefined, "Mozilla/5.0 HeadlessChrome/120", session("owner"))).toBe(false);
    expect(ownerSight(undefined, "Mozilla/5.0", { mode: "on", identity: { kind: "legacy", host: true } as never })).toBe(false);
  });
});
