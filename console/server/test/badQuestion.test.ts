import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { createStore } from "../src/store.js";
import { createSpineWriter, applyAnswer } from "../src/inbox/spineWrite.js";
import { createReview } from "../src/review/review.js";
import { outcomeKind } from "../src/inbox/routes.js";
import { parseAskLog } from "../src/inbox/askRepeat.js";
import { badQuestions, fold, parseEvents, appendEvents, type AskEvent } from "../src/asks/askLog.js";
import { BAD_QUESTION, badQuestionBrief, badQuestionWords, isBadQuestion } from "../src/inbox/badQuestion.js";
import { makeRepo, spineText, web } from "./reviewFixture.js";

/**
 * The owner's note on a card, 6 Dec 01:55Z: "I want a button to signal bad question. I don't get this card".
 * One press takes the card off his inbox, sends its row back to its owner to rewrite or drop (never an answer, never done),
 * wakes the owner with the card's text and his words, and is counted per team per week.
 */
describe("Bad question: the words", () => {
  it("the button's words, with or without his reason, are recognised", () => {
    expect(badQuestionWords()).toBe("bad question: rewrite this card or drop it");
    expect(badQuestionWords(" I don't get this card ")).toBe("bad question: rewrite this card or drop it. His words: I don't get this card");
    expect(isBadQuestion("Bad question: rewrite this card or drop it")).toBe(true);
    expect(isBadQuestion("Yes")).toBe(false);
    expect(isBadQuestion(undefined)).toBe(false);
  });

  it("the owner's brief carries the card's text, his press and his reason, and says it is no answer", () => {
    const b = badQuestionBrief({ by: "Sam", ref: "E907-A3", title: "Mestre route", text: "Which train to Mestre?", reason: "I don't get this card" });
    expect(b).toContain("Sam pressed Bad question on E907-A3's card");
    expect(b).toContain("The card said: Which train to Mestre?");
    expect(b).toContain("His words: I don't get this card");
    expect(b).toContain("It is not an answer and the row is not done");
    expect(badQuestionBrief({ by: "Sam", ref: "X-1", title: "t" })).toContain("He gave no reason");
  });
});

describe("Bad question on an ask: feedback, never an answer", () => {
  it("is sent as feedback and stays feedback on an approve ask", () => {
    expect(outcomeKind({ source: "ask", ask: "approve" }, "feedback", badQuestionWords())).toBe("feedback");
  });

  it("the ask line becomes his feedback line and the row it names reopens for its owner", () => {
    const text = [
      "# EPIC-907",
      "",
      "## Waiting on",
      "",
      "- [ask E907-A3: decide @Sam since 2026-12-05 row E907-S3] Which train do we take to Mestre tonight?",
      "",
      "## Issue Ledger",
      "",
      "| Issue | Title | Needs | Status |",
      "|---|---|---|---|",
      "| E907-S3 | Mestre route | Sam | blocked |",
      "",
    ].join("\n");
    const e = applyAnswer(text, { id: "x", source: "ask", question: "Which train do we take to Mestre tonight?", code: "E907-A3", row: "E907-S3" }, badQuestionWords("I don't get this card"), "2026-12-06", "Sam", true);
    expect(e.how).toBe("flip");
    if (e.how !== "flip") return;
    expect(e.text).toContain("[feedback E907-A3 2026-12-06 @Sam]");
    expect(e.text).toContain("— feedback: bad question: rewrite this card or drop it. His words: I don't get this card");
    expect(e.text).not.toContain("[answered");
    expect(e.text).toMatch(/\| E907-S3 \| Mestre route \| Sam \| active \(feedback E907-A3 by Sam 2026-12-06, round 2: bad question/);
  });

  it("is no prior answer the ask gate reads", () => {
    const evs: AskEvent[] = [
      { ev: "open", id: "E907-A3", at: "2026-12-05T20:00:00.000Z", kind: "ask", what: "Which train to Mestre?" },
      { ev: "bad", id: "E907-A3", at: "2026-12-06T01:55:00.000Z", kind: "ask", by: "tap", what: "Which train to Mestre?", team: "Team desk" },
    ];
    expect(parseAskLog(evs.map((e) => JSON.stringify(e)).join("\n"))).toHaveLength(0);
  });
});

describe("Bad question counted per team per week", () => {
  const ev = (id: string, at: string, team?: string, repo = "acme", what = "q"): AskEvent => ({ ev: "bad", id, at, kind: "card", by: "tap", what, repo, ...(team ? { team } : {}) });
  it("counts each team's presses by week, most first, a TEST card left out", () => {
    const events = [
      ev("a", "2026-11-30T10:00:00.000Z", "Team desk"),
      ev("b", "2026-12-01T10:00:00.000Z", "EpicLeads"),
      ev("c", "2026-12-06T01:55:00.000Z", "Team desk"),
      ev("d", "2026-12-06T02:00:00.000Z", "Team desk"),
      ev("e", "2026-12-06T02:05:00.000Z", undefined, "home_repo"),
      ev("t", "2026-12-06T02:10:00.000Z", "Team desk", "acme", "TEST card"),
    ];
    const v = badQuestions(events, "2026-12-06T12:00:00.000Z");
    expect(v.thisWeek).toBe(5);
    expect(v.byWeek).toEqual([{ week: "2026-11-30", total: 5, teams: [{ team: "Team desk", n: 3 }, { team: "EpicLeads", n: 1 }, { team: "home_repo", n: 1 }] }]);
    expect(fold(events, "2026-12-06T12:00:00.000Z").badQuestions.thisWeek).toBe(5);
    // a bad question is never an ask he was asked
    expect(fold(events, "2026-12-06T12:00:00.000Z").rows).toHaveLength(0);
  });

  it("two presses at different times are two events; the same press twice is one", () => {
    const one = ev("a", "2026-12-06T01:55:00.000Z", "Team desk");
    const r = appendEvents("", [one, one, ev("a", "2026-12-06T03:00:00.000Z", "Team desk")]);
    expect(parseEvents(r.text)).toHaveLength(2);
  });
});

describe("a review card sent back as a Bad question", () => {
  let tmp: string;
  const savedEnv = { g: process.env.GIT_CONFIG_GLOBAL, s: process.env.GIT_CONFIG_SYSTEM };
  beforeEach(() => {
    process.env.GIT_CONFIG_GLOBAL = "/dev/null";
    process.env.GIT_CONFIG_SYSTEM = "/dev/null";
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "console-e48s258-"));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
    for (const [k, v] of [["GIT_CONFIG_GLOBAL", savedEnv.g], ["GIT_CONFIG_SYSTEM", savedEnv.s]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("goes back to its owner (never done), keeps his press on a Decisions line, wakes the owner and is counted for its team", async () => {
    const EPIC = "docs/spines/epic-40.md";
    const LIVE = "https://team.example/route";
    const decisions = ["## Decisions", "", "| Date | Outcome | Decision | Summary | Evidence | Revisit |", "|---|---|---|---|---|---|", ""];
    const repo = makeRepo(tmp, "home_repo", {
      "docs/spines/root.md": "# EPIC: home_repo\n\nRoot spine: self\nIntegration policy: main-direct\n\n## Current State\n\nStatus: active\n",
      [EPIC]: spineText("PLAN-40", "Routes", [{ id: "E907-S4", title: "The Mestre route was answered for last night", status: "review", evidence: `[route](${LIVE})` }], decisions),
    });
    const db = openDb(path.join(tmp, "console.db"));
    const store = createStore(db);
    const m = store.createMilestone({ title: "Team desk", repo: "home_repo", path: "docs/spines/root.md", owner: "", paused: false });
    const dm = store.createPersona({ name: "Delivery manager", remit: "d", skills: [], model: "", mayWrite: false });
    store.createAssignment({ milestoneId: m.id, personaId: dm.id, cadence: { type: "interval", everyMinutes: 60 }, enabled: false });
    const woke: string[] = [];
    const counted: { ref: string; team?: string; kind: string; words?: string }[] = [];
    const review = createReview(db, {
      store,
      reposRoot: tmp,
      writer: createSpineWriter(),
      cycle: { runNowRequest: async (_id: string, o: { instructions?: string }) => (woke.push(o.instructions ?? ""), { run: { id: "run_new" } }) },
      live: { fetch: web({ [LIVE]: 200 }).f, consoleHosts: [] },
      onBadQuestion: () => (d) => void counted.push(d),
    });
    await review.list({ wait: true });
    const card = (await review.list()).find((i) => i.ref === "E907-S4")!;
    expect(card).toBeDefined();
    const r = await review.deny(card.id, "I don't get this card", { badQuestion: true });
    expect("error" in r ? r : r.item).toMatchObject({ state: "relaunched" });
    const today = new Date().toISOString().slice(0, 10);
    const line = repo.rowLine(EPIC, "E907-S4")!;
    expect(line).toContain(`relaunched by Sam ${today}: ${BAD_QUESTION}: rewrite this card or drop it. His words: I don't get this card`);
    expect(line).not.toMatch(/\| done|superseded/);
    expect(repo.read(EPIC)).toContain(`[bad question ${today} @Sam] E907-S4`);
    expect(woke[0]).toContain("pressed Bad question on E907-S4's card");
    expect(woke[0]).toContain("His words: I don't get this card");
    expect(woke[0]).toContain("It is not an answer and the row is not done");
    expect(counted[0]).toMatchObject({ ref: "E907-S4", team: "Team desk", kind: "card", words: "I don't get this card" });
    // it left the inbox
    expect((await review.list()).find((i) => i.ref === "E907-S4" && i.state === "review")).toBeUndefined();
    db.close();
  });
});

describe("a held post sent back as a Bad question", () => {
  it("goes back to its writer as a new iteration with the bad question words (never scheduled, never dropped) and is counted", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "console-badpost-"));
    const db = openDb(path.join(tmp, "console.db"));
    const store = createStore(db);
    const m = store.createMilestone({ title: "Launch week", repo: "social", path: "docs/spines/root.md", owner: "", paused: false });
    const id = "post~social~P-0063";
    const card = { id, kind: "post", title: "TEST post", liveUrl: "/posts/social/P-0063", ref: "P-0063", repo: "social", path: "data/posts.md", milestoneId: m.id, status: "held", state: "review", createdAt: "2026-12-07", links: [], closes: { row: "", epic: "", openRows: [], openAsks: [] }, verdict: { kind: "card" }, post: { tenantId: "social", repo: "social", id: "P-0063", title: "TEST post", text: "Words.", images: [], project: { name: "TEST" } } } as const;
    const calls: string[] = [];
    const write = { action: "revise", id: "P-0063", commit: "abc1234", push: { ok: true } as never, files: [] };
    const posts = {
      list: async () => [card as never],
      get: async () => card as never,
      schedule: async () => (calls.push("schedule"), { item: card as never, write }),
      relaunch: async (_id: string, feedback: string) => (calls.push(`relaunch:${feedback}`), { item: { ...card, state: "relaunched" } as never, write }),
      deny: async () => (calls.push("deny"), { item: card as never, write }),
    };
    const counted: { ref: string; team?: string; kind: string; words?: string; what: string }[] = [];
    const review = createReview(db, { store, reposRoot: tmp, writer: createSpineWriter(), live: { fetch: web({}).f, consoleHosts: [] }, posts: () => posts, onBadQuestion: () => (d) => void counted.push(d) });
    const r = await review.deny(id, "too salesy", { badQuestion: true });
    expect("error" in r ? r : r.item).toMatchObject({ state: "relaunched" });
    expect(calls).toEqual(["relaunch:bad question: rewrite this card or drop it. His words: too salesy"]);
    expect(counted[0]).toMatchObject({ ref: "P-0063", team: "Launch week", kind: "card", words: "too salesy", what: "TEST post" });
    // Decline on a held post still drops it (the third outcome), unchanged
    await review.deny(id, "");
    expect(calls[1]).toBe("deny");
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
