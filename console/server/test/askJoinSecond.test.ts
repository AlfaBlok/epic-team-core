import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb, type DB } from "../src/db.js";
import { buildTree, type Tree } from "../src/adapters/tree.js";
import { asksFor } from "../src/inbox/asks.js";
import { JOIN_NEAR_MS, JOIN_WAIT_MS, joinOf, joinProblem, type JoinAsk } from "../src/inbox/joinAsk.js";
import { waitingAndHeld } from "../src/inbox/waiting.js";
import { createStore, type Milestone } from "../src/store.js";

/**
 * E948-S261 (the owner's chat 6 Dec ~02:00Z, request ch_ec6acf4c: "Cards missing, duplicate cards, non sensical cards. It's
 * a mess."): on 6 Dec two runs wrote E983-A24 in the same minute (00:53:28Z and 00:53:54Z), and E983-A23 was written 25 min
 * after E983-A22 on the same question; he saw two cards each time. A second ask joins the first before it reaches him.
 */
const NOW = Date.parse("2026-12-06T01:00:00Z");
const ask = (o: Partial<JoinAsk> & { at: string }): JoinAsk => ({ question: "", state: "open", ...o });
const Q1 = "should the secrets key result count only the keys we are allowed to delete?";
// E983-A23's own words: another run, another row, 25 min later
const Q2 = "should this key result count only the keys outside the keep rule? It reads 23 and cannot reach 0";

describe("joinOf: a second ask joins the first", () => {
  it("the same code written twice: the second line joins the first, whatever its words", () => {
    const a = ask({ code: "E983-A24", row: "E983-S40", question: Q1, at: "s.md:000423", writtenAt: NOW - 30_000 });
    const b = ask({ code: "E983-A24", row: "E983-S40", question: Q2, at: "s.md:000424", writtenAt: NOW - 56_000 });
    expect(joinOf(a, [a, b], () => "different", NOW)).toBeUndefined();
    expect(joinOf(b, [a, b], () => "different", NOW)).toEqual({ code: "E983-A24", why: "same-code" });
  });

  it("same row, same question in nearly the same words: joins at once, no judge needed", () => {
    const a = ask({ code: "X-A1", row: "X-S1", question: "Do we keep the old inbox page for testers until Friday?", at: "s.md:000010", writtenAt: NOW - 60_000 });
    const b = ask({ code: "X-A2", row: "X-S1", question: "Do we keep the old inbox page for the testers until Friday?", at: "s.md:000011", writtenAt: NOW - 50_000 });
    expect(joinOf(b, [a, b], () => "different", NOW)).toEqual({ code: "X-A1", why: "same-row" });
  });

  it("other words, the judge not ruled yet: it waits for the ruling, then joins if the same and reaches him if not", () => {
    const a = ask({ code: "E983-A22", row: "E983-S40", question: Q1, at: "s.md:000010", writtenAt: NOW - 25 * 60_000 });
    const b = ask({ code: "E983-A23", row: "E983-S209", question: Q2, at: "s.md:000011", writtenAt: NOW - 60_000 });
    expect(joinOf(b, [a, b], () => undefined, NOW)).toEqual({ code: "E983-A22", why: "pending", releaseAt: NOW - 60_000 + JOIN_WAIT_MS });
    // a different row written more than the hour later is not "minutes after": it reaches him
    const c = ask({ ...b, writtenAt: a.writtenAt! + JOIN_NEAR_MS + 60_000 });
    expect(joinOf(c, [a, c], () => undefined, c.writtenAt! + 1000)).toBeUndefined();
    // on the same row the judge's ruling decides
    const d = ask({ ...b, row: "E983-S40" });
    expect(joinOf(d, [a, d], () => "same", NOW)).toEqual({ code: "E983-A22", why: "same-row" });
    expect(joinOf(d, [a, d], () => "different", NOW)).toBeUndefined();
    // the judge never rules (no key): past the wait it reaches him
    expect(joinOf(d, [a, d], () => undefined, NOW + JOIN_WAIT_MS)).toBeUndefined();
  });

  it("a follow-up that names the earlier code, an older ask already answered, or the first itself never join", () => {
    const a = ask({ code: "X-A1", row: "X-S1", question: Q1, at: "s.md:000010", writtenAt: NOW - 60_000 });
    const b = ask({ code: "X-A2", row: "X-S1", question: Q1, at: "s.md:000011", writtenAt: NOW - 30_000, more: "after your answer on X-A1" });
    expect(joinOf(b, [a, b], () => "same", NOW)).toBeUndefined();
    const done = ask({ ...a, state: "answered" });
    const b2 = ask({ ...b, more: "" });
    expect(joinOf(b2, [done, b2], () => "same", NOW)).toBeUndefined();
    expect(joinOf(a, [a, b2], () => "same", NOW)).toBeUndefined();
  });

  it("an open line whose code he already answered on the same row joins that answer", () => {
    const done = ask({ code: "X-A3", row: "X-S1", question: Q1, state: "answered", at: "s.md:000010" });
    const twin = ask({ code: "X-A3", row: "X-S1", question: Q2, at: "s.md:000011" });
    expect(joinOf(twin, [done, twin], () => "different", NOW)?.why).toBe("answered-code");
    expect(joinProblem({ code: "X-A3", why: "answered-code" })).toMatch(/^joins X-A3: the owner already answered X-A3/);
  });
});

// The whole read path: two runs write the same question into one spine at once; his inbox shows one card.
const LINK = "https://cloud.epicteam.app/sets/epicteam-multitenant";
const line = (code: string, row: string, q: string) =>
  `- [ask ${code}: decide @Sam since 2026-11-01 row ${row}] [The secrets light](${LINK}) : You decide: ${q} — options: Yes: count only those | No: keep counting all — recommend: yes — about: the secrets light`;
const doc = (asks: string[]) => `# E983: Accounts\n\n## Current State\n\nStatus: active\nWaiting on: none\n\n## Issue Ledger\n\n| ID | Owner | Status |\n|---|---|---|\n| E983-S40 | Ticket worker | waiting |\n| E983-S209 | Ticket worker | waiting |\n\n## Waiting on\n\n${asks.join("\n")}\n`;

let reposRoot: string;
let db: DB;
const repoDir = () => path.join(reposRoot, "home_repo");
beforeEach(() => {
  reposRoot = fs.mkdtempSync(path.join(os.tmpdir(), "console-e48s261-"));
  fs.mkdirSync(path.join(repoDir(), ".git"), { recursive: true });
  fs.mkdirSync(path.join(repoDir(), "docs/spines"), { recursive: true });
  fs.writeFileSync(path.join(repoDir(), ".git/config"), `[remote "origin"]\n\turl = https://github.com/Acme/home_repo.git\n`);
});
afterEach(() => {
  db?.close();
  fs.rmSync(reposRoot, { recursive: true, force: true });
});

async function cardsOf(lines: string[], writtenAgo: number[]) {
  const rel = "docs/spines/e983.md";
  fs.writeFileSync(path.join(repoDir(), rel), doc(lines));
  db = openDb(path.join(reposRoot, "c.db"));
  const store = createStore(db);
  const m = store.createMilestone({ title: "EPIC-983", repo: "Acme/home_repo", path: rel, owner: "", paused: false });
  const treeFor = (x: Milestone): Tree => {
    const t = buildTree(reposRoot, x, undefined);
    t.asks = { [x.path]: asksFor(repoDir(), x.path) };
    return t;
  };
  const text = doc(lines).split("\n");
  // git blame: each ask line written `writtenAgo` ms ago, in the order given
  const blame = async () => text.map((l) => {
    const i = lines.indexOf(l);
    return i >= 0 ? new Date(Date.now() - writtenAgo[i]!).toISOString() : "2026-11-01T00:00:00.000Z";
  });
  const r = await waitingAndHeld({ store, reposRoot, treeFor: async (x) => treeFor(x), blame, firstAdded: async () => undefined }, m);
  return { cards: r.items.filter((i) => i.source === "ask"), held: r.held };
}

describe("E948-S261 two runs, one question, one card", () => {
  it("the same code written twice in the same minute (E983-A24, 26 s apart): one card, the second joins the first", async () => {
    const { cards, held } = await cardsOf([line("E983-A24", "E983-S40", Q1), line("E983-A24", "E983-S40", Q2)], [56_000, 30_000]);
    expect(cards.map((c) => c.code)).toEqual(["E983-A24"]);
    expect(held.find((h) => h.code === "E983-A24")?.reason).toMatch(/^joins E983-A24: a second line with the same code/);
  });

  it("two codes on the same question written at once, the meaning not judged yet: one card, the second waits to join", async () => {
    const { cards, held } = await cardsOf([line("E983-A22", "E983-S40", Q1), line("E983-A23", "E983-S209", Q2)], [40_000, 20_000]);
    expect(cards.map((c) => c.code)).toEqual(["E983-A22"]);
    expect(held.find((h) => h.code === "E983-A23")?.reason).toMatch(/^waits to join E983-A22/);
  });

  it("two different questions on one spine written hours apart: both reach him", async () => {
    const other = "should the weekly report go out on Monday mornings instead of Friday evenings?";
    const { cards } = await cardsOf([line("E983-A22", "E983-S40", Q1), line("E983-A23", "E983-S209", other)], [5 * 3600_000, 3 * 3600_000]);
    expect(cards.map((c) => c.code).sort()).toEqual(["E983-A22", "E983-A23"]);
  });
});
