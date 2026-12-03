import fs from "node:fs";
import path from "node:path";
import { resolveRepo } from "../adapters/repos.js";
import type { Store } from "../store.js";

/**
 * E948-S244 his inbox compacted (the owner's note e-25438b, 3 Dec: "can we have like one page that is the combination of
 * the other pages so that I have like one-- I'm loading the context once"). Every two hours scripts/inbox_compact.py
 * groups the open review cards that move one objective and writes the groups into `docs/inbox/compact.json` of the
 * home repo (the repo is the record, root L-45), with one page per group. The console only reads the file: each listed
 * card of a group still open with another card of it gets `compact` (the group, its topic, its page, how many of it are
 * listed), and his inbox draws those cards side by side under one line linking the page. Every card stays a card with
 * its own buttons; a group with one card left listed is no group.
 */
export const COMPACT_FILE = "docs/inbox/compact.json";

export interface CompactGroup {
  id: string;
  topic: string;
  objective?: string;
  page?: string;
  members: { id: string; repo?: string; ref?: string; title?: string }[];
}
export interface CompactFile {
  at?: string;
  groups: CompactGroup[];
}
export interface CompactStamp {
  id: string;
  topic: string;
  page?: string;
  /** how many cards of the group the list holds now */
  size: number;
  /** when the pass wrote the groups */
  at?: string;
}

/** parse the file; anything broken is no groups (the inbox then shows every card on its own, as before). */
export function parseCompact(text: string | undefined): CompactFile | undefined {
  try {
    const f = JSON.parse(text ?? "") as Partial<CompactFile>;
    if (!Array.isArray(f.groups)) return undefined;
    const groups = f.groups.filter((g): g is CompactGroup => !!g && typeof g.id === "string" && typeof g.topic === "string" && Array.isArray(g.members));
    return { ...(typeof f.at === "string" ? { at: f.at } : {}), groups };
  } catch {
    return undefined;
  }
}

/** each listed card of a group with two or more cards listed, stamped `compact`; every other card unchanged. */
export function stampCompact<T extends { id: string; repo?: string; ref?: string }>(items: T[], file: CompactFile | undefined): (T & { compact?: CompactStamp })[] {
  if (!file?.groups.length) return items;
  const groupOf = new Map<string, CompactGroup>();
  for (const g of file.groups)
    for (const m of g.members) {
      groupOf.set(m.id, g);
      if (m.repo && m.ref) groupOf.set(`${m.repo}:${m.ref}`, g);
    }
  const of = (i: T) => groupOf.get(i.id) ?? (i.repo && i.ref ? groupOf.get(`${i.repo}:${i.ref}`) : undefined);
  const size = new Map<string, number>();
  for (const i of items) {
    const g = of(i);
    if (g) size.set(g.id, (size.get(g.id) ?? 0) + 1);
  }
  return items.map((i) => {
    const g = of(i);
    const n = g ? size.get(g.id) ?? 0 : 0;
    if (!g || n < 2) return i;
    return { ...i, compact: { id: g.id, topic: g.topic, ...(g.page ? { page: g.page } : {}), size: n, ...(file.at ? { at: file.at } : {}) } };
  });
}

/** the world's groups: the first checkout its milestones track (milestone order) that holds the file; read again only when it changes. */
export function worldCompact(store: Pick<Store, "listMilestones">, reposRoot: string): CompactFile | undefined {
  const seen = new Set<string>();
  for (const m of store.listMilestones({ includeSettled: true })) {
    const r = m.repo ? resolveRepo(reposRoot, m.repo) : undefined;
    if (!r || seen.has(r.path)) continue;
    seen.add(r.path);
    const file = path.join(r.path, COMPACT_FILE);
    let st: fs.Stats;
    try {
      st = fs.statSync(file);
    } catch {
      continue;
    }
    const hit = memo.get(file);
    if (hit && hit.mtime === st.mtimeMs) return hit.parsed;
    let text: string | undefined;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const parsed = parseCompact(text);
    memo.set(file, { mtime: st.mtimeMs, parsed });
    return parsed;
  }
  return undefined;
}
const memo = new Map<string, { mtime: number; parsed: CompactFile | undefined }>();
