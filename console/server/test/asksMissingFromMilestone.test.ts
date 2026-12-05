import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { asksFor, parseAsks } from "../src/inbox/asks.js";
import { waitingAndHeld, waitingForMilestone } from "../src/inbox/waiting.js";
import type { Tree, TreeNode } from "../src/adapters/tree.js";
import { openDb, type DB } from "../src/db.js";
import { createStore } from "../src/store.js";

/**
 * Open asks that never reached the owner's inbox:
 *  - a spine sat twice in the milestone tree, first under a superseded ledger row of an older plan and then, as a
 *    `repeat`, at its live place; the first (closed) copy was the file's node, so every ask in it was skipped.
 *  - `row A, B` is no tag spines.py reads, so its `waiting_on` lacked the ask and the console kept only what that list named.
 */

let tmp: string;
const dbs: DB[] = [];
beforeEach(() => (tmp = fs.mkdtempSync(path.join(os.tmpdir(), "e48s239-"))));
afterEach(() => {
  dbs.splice(0).forEach((d) => d.close());
  fs.rmSync(tmp, { recursive: true, force: true });
});

const CHILD = "docs/spines/product.md";
const SPINE = (...lines: string[]) => `# PLAN-7: Product\n\n## Current State\n\nStatus: active\n\n## Waiting on\n\n${lines.join("\n")}\n`;
const ASK = "- [ask PLAN-7-A20: approve @Sam since 2026-11-29 row PLAN-7-T53] Do we invite each payer to a call? — recommend: yes — unblocks: PLAN-7-T53 — why Sam: it puts him on a call with a customer, only he can give his time — about: a call with each payer — details: https://team.example.com/x";

const node = (key: string, o: Partial<TreeNode> = {}): TreeNode => ({ key, id: key, kind: "spine", title: key, status: "active", color: "blue", children: [], flags: [], ...o });

describe("an open ask in a spine the tree reaches twice", () => {
  it("is read from the live copy when the first copy sits under a superseded row", async () => {
    const reposRoot = path.join(tmp, "repos");
    const repo = path.join(reposRoot, "team");
    fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
    fs.writeFileSync(path.join(repo, ".git", "config"), `[remote "origin"]\n\turl = https://github.com/Acme/team.git\n`);
    fs.mkdirSync(path.join(repo, "docs", "spines"), { recursive: true });
    fs.writeFileSync(path.join(repo, "docs", "spines", "root.md"), "# Root\n\n## Current State\n\nStatus: active\n");
    fs.writeFileSync(path.join(repo, CHILD), SPINE(ASK));

    const db = openDb(":memory:");
    dbs.push(db);
    const store = createStore(db);
    const m = store.createMilestone({ title: "team", repo: "Acme/team", path: "docs/spines/root.md", owner: "Sam", paused: false });
    const asks = asksFor(repo, CHILD);
    expect(asks.map((a) => a.code)).toEqual(["PLAN-7-A20"]);
    // root → old plan (its ledger row for the product spine superseded, expanded first) and the product epic (a repeat).
    const old = node("root/plan", {
      path: "docs/spines/plan.md",
      children: [node("root/plan/#6", { path: CHILD, status: "superseded", color: "grey", children: [node("root/plan/#6/PLAN-7-T53", { kind: "ticket", id: "PLAN-7-T53", status: "draft", color: "grey" })] })],
    });
    const live = node("root/product", { path: CHILD, flags: ["repeat"] });
    const tree = { milestoneId: m.id, root: node("root", { path: "docs/spines/root.md", children: [old, live] }), asks: { [CHILD]: asks } } as unknown as Tree;

    const both = await waitingAndHeld({ store, reposRoot, treeFor: async () => tree, blame: async () => undefined, firstAdded: async () => undefined }, m);
    expect(both.held.map((h) => h.reason)).toEqual([]);
    const items = both.items.filter((i) => i.source === "ask");
    expect(items.map((i) => [i.code, i.state, i.path])).toEqual([["PLAN-7-A20", "open", CHILD]]);
  });
});

describe("an open coded ask spines.py's waiting_on lacks", () => {
  const put = (text: string) => {
    fs.mkdirSync(path.join(tmp, "docs", "spines"), { recursive: true });
    fs.writeFileSync(path.join(tmp, CHILD), text);
  };
  const entry = (code: string, question: string, state = "answered") => ({ code, who: "Sam", ask: "do", question, state });

  it("still reaches the owner from the file (a two-row tag, or a line newer than the last run)", () => {
    put(SPINE("- [ask PLAN-9-A24: do @Sam since 2026-11-29 row PLAN-9-T15, PLAN-9-T18] Press Send on the reminder to the accountant? — unblocks: PLAN-9-T15 — details: https://team.example.com/x", "- [answered PLAN-9-A23 2026-11-27 @Sam] Fix the list?"));
    const asks = asksFor(tmp, CHILD, [entry("PLAN-9-A23", "Fix the list?")]);
    expect(asks.map((a) => [a.code, a.state])).toEqual([
      ["PLAN-9-A23", "answered"],
      ["PLAN-9-A24", "open"],
    ]);
    // the first row it names, without the comma
    expect(asks.find((a) => a.code === "PLAN-9-A24")?.row).toBe("PLAN-9-T15");
  });

  it("an ask spines.py lists is not added twice, and an uncoded line stays spines.py's call", () => {
    put(SPINE("- [ask PLAN-9-A24: do @Sam since 2026-11-29 row PLAN-9-T15] Press Send? — details: https://team.example.com/x", "- [ask: decide @Sam since 2026-11-29] Which one?"));
    const asks = asksFor(tmp, CHILD, [entry("PLAN-9-A24", "Press Send?", "open")]);
    expect(asks.map((a) => a.code)).toEqual(["PLAN-9-A24"]);
    expect(parseAsks(SPINE("- [ask PLAN-9-A24: do @Sam since 2026-11-29 row PLAN-9-T15; PLAN-9-T18] Press Send? — details: https://team.example.com/x"), CHILD)[0]?.row).toBe("PLAN-9-T15");
  });
});
