import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { createStore } from "../src/store.js";
import { createSpineWriter } from "../src/inbox/spineWrite.js";
import { createReview } from "../src/review/review.js";
import { createTicketQueue } from "../src/tickets/ticketQueue.js";
import { ownerName } from "../src/identity.js";
import { makeRepo, spineText, web } from "./reviewFixture.js";

/**
 * E948-S315: the owner relaunched a card with new words, but the ticket's round kept his older note from the evening
 * before: his press never reached the ticket's comments, so the card check held the card against the older note.
 */
const RELAUNCH =
  "But I don't want you to give me short rentals unless you already checked what the monthly price is. I'm looking more like for that one guest house. You can see on their website that they have monthly rates, right? So, what are the equivalents to it elsewhere in the region? Not short rentals, but a monthly place that's really well reviewed.";

describe("a relaunch is the ticket's newest round (E948-S315)", () => {
  it("his relaunch words after an older note start the round and are kept whole", () => {
    const db = openDb(":memory:");
    let now = Date.parse("2026-12-09T10:51:00Z");
    const q = createTicketQueue(db, { now: () => new Date(now) });
    const k = q.file({ repo: "home_repo", code: "E907-S30", title: "URGENT: places to stay", urgent: true }).id;
    now = Date.parse("2026-12-09T12:09:47Z");
    q.observe(k, { state: "in_inbox", cardId: "rv_1" });
    now = Date.parse("2026-12-09T19:40:11Z");
    q.comment(k, { by: ownerName(), text: "I like this town, the old quarter is lovely" });
    now = Date.parse("2026-12-10T01:04:36Z");
    q.comment(k, { by: ownerName(), text: RELAUNCH }); // the review's onRelaunched
    now = Date.parse("2026-12-10T01:05:13Z");
    const w = q.observe(k, { state: "working" })!;
    expect(w.roundAt).toBe("2026-12-10T01:04:36.000Z");
    const row = db.prepare("SELECT round_words FROM ticket_queue WHERE key = ?").get(k) as { round_words: string };
    expect(row.round_words.endsWith(RELAUNCH)).toBe(true); // whole: its ask sits past 300 characters
    // the card goes to his inbox, then leaves it for its check with no new word of his: the round he asked stays
    now = Date.parse("2026-12-10T01:58:54Z");
    q.observe(k, { state: "in_inbox" });
    now = Date.parse("2026-12-10T02:00:53Z");
    const held = q.observe(k, { state: "answer_ready" })!;
    expect(held.roundAt).toBe("2026-12-10T01:04:36.000Z");
    expect((db.prepare("SELECT round_words FROM ticket_queue WHERE key = ?").get(k) as { round_words: string }).round_words).toContain("Not short rentals");
    // the team's lines stay short
    q.comment(k, { by: "review gate", text: "x".repeat(900) });
    expect(q.get(k)!.comments.at(-1)!.text.length).toBe(300);
  });
});

describe("Changes wanted puts his words on the ticket (E948-S315)", () => {
  let tmp = "";
  const savedEnv = { g: process.env.GIT_CONFIG_GLOBAL, s: process.env.GIT_CONFIG_SYSTEM };
  beforeEach(() => {
    process.env.GIT_CONFIG_GLOBAL = "/dev/null";
    process.env.GIT_CONFIG_SYSTEM = "/dev/null";
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "console-e948s315-"));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
    for (const [k, v] of [["GIT_CONFIG_GLOBAL", savedEnv.g], ["GIT_CONFIG_SYSTEM", savedEnv.s]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("a relaunch calls onRelaunched with the row and his words", async () => {
    const EPIC = "docs/spines/epic-40.md";
    const LIVE = "https://team.example/places";
    makeRepo(tmp, "home_repo", {
      "docs/spines/root.md": "# EPIC: home_repo\n\nRoot spine: self\nIntegration policy: main-direct\n\n## Current State\n\nStatus: active\n",
      [EPIC]: spineText("PLAN-40", "Places", [{ id: "E907-S5", title: "Places to stay were listed", status: "review", evidence: `[places](${LIVE})` }]),
    });
    const db = openDb(path.join(tmp, "console.db"));
    const store = createStore(db);
    const m = store.createMilestone({ title: "Team desk", repo: "home_repo", path: "docs/spines/root.md", owner: "", paused: false });
    const dm = store.createPersona({ name: "Delivery manager", remit: "d", skills: [], model: "", mayWrite: false });
    store.createAssignment({ milestoneId: m.id, personaId: dm.id, cadence: { type: "interval", everyMinutes: 60 }, enabled: false });
    const said: string[][] = [];
    const review = createReview(db, {
      store,
      reposRoot: tmp,
      writer: createSpineWriter(),
      cycle: { runNowRequest: async () => ({ run: { id: "run_new" } }) },
      live: { fetch: web({ [LIVE]: 200 }).f, consoleHosts: [] },
      onRelaunched: (repo, ref, by, words) => void said.push([repo, ref, by, words]),
    });
    await review.list({ wait: true });
    const card = (await review.list()).find((i) => i.ref === "E907-S5")!;
    const r = await review.relaunch(card.id, "Not short rentals, a monthly place");
    expect("error" in r ? r : r.item).toMatchObject({ state: "relaunched" });
    expect(said).toEqual([["home_repo", "E907-S5", expect.any(String), "Not short rentals, a monthly place"]]);
  });
});
