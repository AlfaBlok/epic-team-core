import { stripInline } from "../adapters/markdown.js";
import { isClosed, type SpinesWait, type Tree, type TreeNode } from "../adapters/tree.js";
import { treeOff, type TreeOff } from "../adapters/treeOff.js";
import { scanPlan, type ScanPlan, type ScanRow } from "./refsScan.js";

/**
 * One ask, many references (D19, epicspine-skill human-asks.md §Reference, not ask; interim syntax kept):
 *  - the reference line `- [waits on <code> row <id>] <gloss>` (bare code = this spine's repo) or
 *    `- [waits on <repo>/<code> row <id>] <gloss>`: the row waits on that canonical ask. No fields, never counted,
 *    never a card of its own; `spines.py --json` carries it per node as `waits_on[]` {ref, repo, code, row, state};
 *  - interim, still read: `waits on <repo>/<CODE>` anywhere in a spine line (usually the blocked ledger row);
 *  - on the canonical ask itself, `unblocks:` may name rows of other epics as `<repo>/<row id>`
 *    (e.g. `unblocks: the infra repo/S4, poly-maker/`).
 * The inbox shows one card per canonical code; every referencing milestone is listed on it and gets the answer.
 */
export interface AskReference {
  milestoneId: string;
  milestoneTitle: string;
  /** Spine file and 0-based line of the reference (the `waits on …` line, or the row an `unblocks:` names). */
  path: string;
  line?: number;
  /** Ledger row id the reference sits in, when it sits in a row. */
  row?: string;
  via: "waits_on" | "unblocks";
  /** D19 reference line: the one-line gloss after `[waits on …]`. */
  gloss?: string;
  /** Tree node key of the referencing row/file, for subtree scoping. */
  nodeKey?: string;
  url?: string;
}

/** A `waits on <repo>/<CODE>` found in a spine of a milestone's tree. */
export interface RawRef {
  repo: string;
  code: string;
  path: string;
  line: number;
  row?: string;
  nodeKey?: string;
  /** The row it sits in is done / closed: no longer a live reference (never reported as unresolved). */
  closed: boolean;
  /** D19: the target ask's state as spines.py resolved it (done = consumed: the reference is closed); absent without `waits_on[]`. */
  state?: SpinesWait["state"];
  /** D19 reference line whose `row <id>` matched no ledger row of the file: it covers no row's guessed item. */
  rowUnmatched?: boolean;
  /** D19 reference line: the one-line gloss after the tag. */
  gloss?: string;
}

export interface RowAt {
  path: string;
  line?: number;
  nodeKey: string;
  closed: boolean;
}

/** `waits on <repo>/<CODE>` anywhere in a line; the D19 reference line `- [waits on the infra repo/ row 3] gloss` or `- [waits on row 3] gloss`;
 * `waitingOnLineRefs`: the `waits_on[]` entries spines.py read from a file's free-text `Waiting on:` line (epicspine-skill ticket-34)
 * that no `[waits on …]` reference line accounts for (the console never parses that line for codes itself);
 * `waitingOnTextLine`: 0-based line of that `Waiting on:` (the first after Current State, else the first anywhere). Defined in refsScan.ts. */
export { WAITS_ON, WAITS_ON_LINE, waitingOnLineRefs, waitingOnTextLine } from "./refsScan.js";

export const refKey = (repo: string, code: string) => `${repo.toLowerCase()}/${code.toLowerCase()}`;

/** `<repo>/<row id>` tokens in an ask's `unblocks:` text for repos other than the ask's own (known checkout names only). */
export function unblockRefs(unblocks: string | undefined, knownRepos: string[], selfRepo?: string): { repo: string; row: string }[] {
  if (!unblocks) return [];
  const known = new Map(knownRepos.map((r) => [r.toLowerCase(), r]));
  const out: { repo: string; row: string }[] = [];
  for (const m of stripInline(unblocks).matchAll(/(?<![\w.-])([A-Za-z0-9][\w.-]*)\/([A-Za-z][\w.-]*\d[\w.-]*)/g)) {
    const repo = known.get(m[1].toLowerCase());
    const row = m[2].replace(/[.,;:)\]]+$/, "");
    if (repo && repo.toLowerCase() !== selfRepo?.toLowerCase() && row) out.push({ repo, row });
  }
  return out;
}

interface Visit {
  node: TreeNode;
  rowFile?: string;
}
function walk(root: TreeNode): Visit[] {
  const out: Visit[] = [];
  const go = (n: TreeNode, parentPath?: string) => {
    if (n.flags.includes("cycle") || n.flags.includes("repeat")) return;
    out.push({ node: n, rowFile: parentPath });
    for (const c of n.children) go(c, n.path ?? parentPath);
  };
  go(root);
  return out;
}

/** the tree walked into what the file scan needs (no file reads): cheap, so it stays on the calling thread. */
export function planOf(tree: Tree): ScanPlan {
  const visits = walk(tree.root);
  const files: ScanPlan["files"] = [];
  const seen = new Set<string>();
  const rowsByFile: Record<string, ScanRow[]> = {};
  for (const v of visits) {
    if (v.node.kind === "dod") continue;
    if (v.node.path && !seen.has(v.node.path)) {
      seen.add(v.node.path);
      files.push({ rel: v.node.path, key: v.node.key });
    }
    if (v.rowFile) {
      const id = stripInline(v.node.id);
      (rowsByFile[v.rowFile] ??= []).push({
        id,
        idLower: id.toLowerCase(),
        first: stripInline(v.node.title).split(/\s+/)[0]?.toLowerCase().replace(/[.:)]+$/, "") ?? "",
        key: v.node.key,
        closed: isClosed(v.node) || v.node.color === "green",
      });
    }
  }
  return { files, rowsByFile, waits: tree.waits ?? {} };
}

type Scan = { waits: RawRef[]; rows: Map<string, RowAt> };
const copy = (s: Scan): Scan => ({ waits: s.waits.map((w) => ({ ...w })), rows: new Map(s.rows) });

/**
 * Every `waits on <repo>/<CODE>` in the files of one milestone's tree, and where each ledger row of the tree sits
 * (lower-cased row id → file, line, node), so a canonical ask's `unblocks:` can be matched to rows.
 */
export function scanTree(tree: Tree, repoDir: string, repoName = ""): Scan {
  // one scan per built tree object (the tree memo keeps the object while its files are unchanged).
  const key = `${repoDir}\0${repoName}`;
  const hit = scans.get(tree)?.get(key);
  if (hit && !(hit instanceof Promise)) return copy(hit);
  const out = scanPlan(planOf(tree), repoDir, repoName);
  scans.set(tree, (scans.get(tree) ?? new Map()).set(key, copy(out)));
  return out;
}

/**
 * `scanTree` with the file reads on the tree worker thread (same answer, same one scan per tree object).
 * Without a tree worker (tests, tsx, CONSOLE_TREE_WORKER=0) or when the worker fails, the scan runs here as before.
 */
export async function scanTreeOff(tree: Tree, repoDir: string, repoName = "", off: TreeOff = treeOff()): Promise<Scan> {
  const key = `${repoDir}\0${repoName}`;
  const hit = scans.get(tree)?.get(key);
  if (hit) return copy(await hit);
  if (!off.available()) return scanTree(tree, repoDir, repoName);
  const p = off
    .scanOff(planOf(tree), repoDir, repoName)
    .then((s) => s as Scan)
    .catch(() => scanPlan(planOf(tree), repoDir, repoName));
  const byKey = (scans.get(tree) ?? new Map()).set(key, p);
  scans.set(tree, byKey);
  const out = await p;
  if (byKey.get(key) === p) byKey.set(key, copy(out));
  return copy(out);
}

const scans = new WeakMap<Tree, Map<string, Scan | Promise<Scan>>>();
