import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb, type DB } from "../src/db.js";
import { buildTree, type Tree } from "../src/adapters/tree.js";
import { asksFor, parseAsks } from "../src/inbox/asks.js";
import { cardLink } from "../src/inbox/cardLink.js";
import { repeatProblem, type PriorAnswer } from "../src/inbox/askRepeat.js";
import { waitingAndHeld } from "../src/inbox/waiting.js";
import { pendingItems } from "../src/status/compute.js";
import { createStore, type Milestone } from "../src/store.js";

// E948-S269 (the owner, chat 6 Dec 21:32Z, his screenshot of the house card "What do you decide on Five quick questions so we
// stop going in circles?" with no link and none of its questions: "never i don't never want to see a card that that has no URL
// with it"). The card was the short status row his inbox draws when the full card is not in its list: it carried the
// question only. Now every item carries its one link (inbox/cardLink.ts), the status row with it, and an item without one
// is held at the one floor every item passes (waitingAndHeld).

const HD_A124 =
  "- [ask HD-A124: decide @Sam since 2026-12-06 row HD-S205] You decide: five quick questions so we stop going in circles Why: one exciting path needs your answers — " +
  'context: you asked for it in your voice note e-81dead: "Maybe you can ask me questions" — impact: the next page shows one path, not lists — risk: none, nothing is booked — ' +
  "recommend: answer in one voice note — why Sam: only you know what you can live without — options: 1) The sea, sun or tax? 2) A penthouse or a house with land? — " +
  "unblocks: the next page shows one path — details: http://pages.example.com:9204/unstuck/#questions — about: five questions to get unstuck";
// passes the ask gate (a bare site name in its words) yet its card would show nothing he can tap
const NO_LINK = '- [ask HD-A130: decide @Sam since 2026-12-06 row HD-S205] Do we keep Valencia first? — context: you asked in vn_abc12345 "keep Valencia?", see valencia.es — recommend: yes — about: Valencia first';
const doc = (asks: string[]) => `# EPIC: House\n\n## Current State\n\nStatus: active\nWaiting on: none\n\n## Waiting on\n\n${asks.join("\n")}\n`;

let reposRoot: string;
let db: DB;
const repoDir = () => path.join(reposRoot, "house");
beforeEach(() => {
  reposRoot = fs.mkdtempSync(path.join(os.tmpdir(), "console-e48s269-"));
  fs.mkdirSync(path.join(repoDir(), ".git"), { recursive: true });
  fs.writeFileSync(path.join(repoDir(), ".git/config"), `[remote "origin"]\n\turl = https://github.com/Acme/house.git\n`);
});
afterEach(() => {
  db?.close();
  fs.rmSync(reposRoot, { recursive: true, force: true });
});

async function run(lines: string[], spines?: unknown) {
  fs.writeFileSync(path.join(repoDir(), "EPIC.md"), doc(lines));
  db = openDb(path.join(reposRoot, "c.db"));
  const store = createStore(db);
  const m = store.createMilestone({ title: "House", repo: "Acme/house", path: "EPIC.md", owner: "", paused: false });
  const treeFor = (x: Milestone): Tree => {
    const t = buildTree(reposRoot, x, undefined);
    t.asks = { [x.path]: asksFor(repoDir(), x.path, spines) };
    return t;
  };
  return waitingAndHeld({ store, reposRoot, treeFor: async (x) => treeFor(x), blame: async () => undefined, firstAdded: async () => undefined }, m);
}

describe("E948-S269 every card he sees opens a page", () => {
  it("the house ask keeps its details link as the card's link, even when spines.py glued it into unblocks", async () => {
    // spines.py's own read of the line (6 Dec): `details:` and `about:` glued into `unblocks`, the options one string
    const spines = [
      {
        code: "HD-A124",
        who: "Sam",
        ask: "decide",
        question: "You decide: five quick questions so we stop going in circles Why: one exciting path needs your answers",
        options: ["1) The sea, sun or tax? 2) A penthouse or a house with land?"],
        unblocks: "the next page shows one path — details: http://pages.example.com:9204/unstuck/#questions — about: five questions to get unstuck",
        context: 'you asked for it in your voice note e-81dead: "Maybe you can ask me questions"',
        since: "2026-12-06",
        row: "HD-S205",
        state: "open",
      },
    ];
    const { items, held } = await run([HD_A124], spines);
    const card = items.find((i) => i.code === "HD-A124");
    expect(held.map((h) => h.code)).not.toContain("HD-A124");
    expect(card?.link).toBe("http://pages.example.com:9204/unstuck/#questions");
    // the short status row carries the same link (his screenshot: the question alone)
    const row = pendingItems(items).find((p) => p.code === "HD-A124");
    expect(row?.url).toBe("http://pages.example.com:9204/unstuck/#questions");
  });

  it("an item with no link is held as nothing to check at the one floor, whatever its kind", async () => {
    const { items, held } = await run([NO_LINK]);
    expect(items.find((i) => i.code === "HD-A130")).toBeUndefined();
    expect(held.find((h) => h.code === "HD-A130")?.reason).toMatch(/^nothing to check/);
  });

  it("a spine line on GitHub, a thread or a bare site name is never the card's link", () => {
    const base = { question: "Do we keep Valencia first? See x.com", contextLinks: [{ label: "EPIC.md:41 · Waiting on", url: "https://github.com/Acme/house/blob/HEAD/EPIC.md?plain=1#L41" }, { label: "run thread", url: "https://t3.example/thread/1", threadId: "t1" }] };
    expect(cardLink(base)).toBeUndefined();
    expect(cardLink({ ...base, contextText: "the page https://cloud.example.app/houses/#valencia." })).toBe("https://cloud.example.app/houses/#valencia");
    expect(cardLink({ ...base, contextLinks: [{ label: "docs/EPIC-KEYS.md", url: "https://github.com/Acme/infra/blob/HEAD/docs/EPIC-KEYS.md" }] })).toBeUndefined();
    expect(cardLink({ ...base, contextLinks: [{ label: "notes.md", url: "https://github.com/Acme/house/blob/HEAD/notes.md" }] })).toBe("https://github.com/Acme/house/blob/HEAD/notes.md");
    expect(cardLink({ ...base, stepsLink: { label: "runbook", url: "https://github.com/Acme/house/blob/HEAD/docs/run.md" } })).toBe("https://github.com/Acme/house/blob/HEAD/docs/run.md");
  });
});

describe("E948-S269 a re-raised ask is not held as answered by the ask it replaced", () => {
  it("HD-A125 passes although HD-A124's closing line names it", () => {
    const prior: PriorAnswer = {
      code: "HD-A124",
      repo: "house",
      row: "HD-S205",
      question: "You decide: five quick questions so we stop going in circles",
      answer: "re-raised as HD-A125 with its own page because the questions did not show on this card",
      on: "2026-12-06",
    };
    const a = parseAsks("## Waiting on\n\n- [ask HD-A125: decide @Sam since 2026-12-06 row HD-S205] You decide: five short answers so we stop going in circles — details: https://x.example/questions/")[0]!;
    expect(repeatProblem({ ...a, repo: "house" }, [prior])).toBeUndefined();
    // another ask on the same words is still held
    const b = parseAsks("## Waiting on\n\n- [ask HD-A126: decide @Sam since 2026-12-06 row HD-S205] You decide: five quick questions so we stop going in circles — details: https://x.example/q/")[0]!;
    expect(repeatProblem({ ...b, repo: "house" }, [prior])).toMatch(/^already answered/);
  });
});
