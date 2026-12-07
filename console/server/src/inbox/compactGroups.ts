import fs from "node:fs";
import path from "node:path";
import { resolveRepo } from "../adapters/repos.js";
import type { Store } from "../store.js";
import { DEFAULT_TENANT } from "../db.js";
import type { CardFace } from "../review/face.js";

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

export interface CompactMember {
  id: string;
  repo?: string;
  /** the row's spine (Bring it back on the one card reopens each member row) */
  path?: string;
  ref?: string;
  title?: string;
}
/**
 * E948-S245 (the owner's note e-25438b: "is it three tickets all with a slightly different position, or ... like one
 * ticket?"): the topic's ONE card, written by the pass. Its members leave his inbox while it is open; his one answer on it
 * reaches each member row (mountReview fans the press out). `apart`: cards of the topic that keep their own card (a card
 * that asks its own choice, a buy or a money ask, a deadline, a thing ready for him), drawn beside it.
 */
export interface MergedCard {
  id: string;
  about?: string;
  title: string;
  source?: string;
  taskGoal?: string;
  delivered: { text: string; ok: boolean }[];
  evidence: { url: string; label: string; look?: string };
  decision?: string;
}
export interface CompactGroup {
  id: string;
  topic: string;
  objective?: string;
  page?: string;
  members: CompactMember[];
  card?: MergedCard;
  apart?: (CompactMember & { why?: string })[];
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
    const groups = f.groups
      .filter((g): g is CompactGroup => !!g && typeof g.id === "string" && typeof g.topic === "string" && Array.isArray(g.members))
      .map((g) => {
        const c = g.card;
        const ok = !!c && typeof c.id === "string" && c.id.startsWith(MERGED_PREFIX) && typeof c.title === "string" && Array.isArray(c.delivered) && typeof c.evidence?.url === "string";
        const { card: _card, ...rest } = g;
        return ok ? g : rest;
      });
    return { ...(typeof f.at === "string" ? { at: f.at } : {}), groups };
  } catch {
    return undefined;
  }
}

/** a merged card's id: `cg~<topic id>` (no row has it; every press on it is fanned out to its members). */
export const MERGED_PREFIX = "cg~";
export const isMergedId = (id: string) => id.startsWith(MERGED_PREFIX);

/** a finder of a group's members in a list: by card id, or by repo and row when the card id changed since the pass. */
export function memberOf(members: CompactMember[]): <T extends { id: string; repo?: string; ref?: string }>(i: T) => boolean {
  const ids = new Set(members.map((m) => m.id));
  const rows = new Set(members.filter((m) => m.repo && m.ref).map((m) => `${m.repo}:${m.ref}`));
  return (i) => ids.has(i.id) || (!!i.repo && !!i.ref && rows.has(`${i.repo}:${i.ref}`));
}

/** the members a merged card stands for in this list (its group, the listed cards it holds). */
export function mergedMembers<T extends { id: string; repo?: string; ref?: string }>(id: string, items: T[], file: CompactFile | undefined): { group: CompactGroup; members: T[] } | undefined {
  const group = file?.groups.find((g) => g.card?.id === id);
  if (!group) return undefined;
  const is = memberOf(group.members);
  return { group, members: items.filter(is) };
}

export interface MergedInfo {
  topic: string;
  page?: string;
  members: { id: string; ref?: string; repo?: string; title?: string }[];
}
interface MergeableItem {
  id: string;
  repo?: string;
  ref?: string;
  title: string;
  createdAt: string;
  inboxSince?: string;
  /** first sight: his first sight of the card in this stay (review.ts). */
  seenAt?: string;
  unseen?: boolean;
  liveUrl: string;
  links: { url: string; title?: string }[];
  face?: CardFace;
}

/**
 * E948-S245: each group the pass made one card for, with two or more of its members listed, becomes that ONE card where
 * its first member was; its members leave the list (the card names each, and his answer reaches each). The cards that
 * keep their own card, and groups with no card (two decisions), sit side by side as before (stampCompact). Pure.
 */
export function mergeCompact<T extends MergeableItem>(items: T[], file: CompactFile | undefined): (T & { compact?: CompactStamp; merged?: MergedInfo })[] {
  if (!file?.groups.length) return items;
  let out: (T & { merged?: MergedInfo })[] = items;
  const beside: CompactGroup[] = [];
  for (const g of file.groups) {
    const c = g.card;
    const is = memberOf(g.members);
    const listed = c ? out.filter(is) : [];
    if (!c || listed.length < 2) {
      beside.push({ ...g, members: [...g.members, ...(g.apart ?? [])] });
      continue;
    }
    const first = listed[0];
    const latest = listed.map((i) => i.createdAt).sort().at(-1) ?? first.createdAt;
    const since = listed.map((i) => i.inboxSince).filter((x): x is string => !!x).sort()[0];
    // first sight: the topic card is new to him while any of its cards is; else its age counts from his first sight of any
    const unseen = listed.some((i) => i.unseen);
    const seen = unseen ? undefined : listed.map((i) => i.seenAt).filter((x): x is string => !!x).sort()[0];
    const merged = {
      ...first,
      id: c.id,
      ref: `cg-${g.id}`,
      title: c.title,
      liveUrl: c.evidence.url,
      links: [{ url: c.evidence.url, title: c.evidence.label }],
      createdAt: latest,
      ...(since ? { inboxSince: since } : {}),
      seenAt: seen,
      unseen: unseen || undefined,
      suggested: [],
      started: [],
      lineWith: undefined,
      line: undefined,
      noteMark: undefined,
      snoozedUntil: undefined,
      iteration: undefined,
      summary: undefined,
      ...(first.face
        ? {
            face: {
              ...first.face,
              about: c.about ?? g.topic,
              title: c.title,
              ...(c.source ? { source: c.source } : {}),
              taskGoal: c.taskGoal ?? g.objective ?? g.topic,
              delivered: c.delivered,
              evidence: c.evidence,
              decision: c.decision,
              screenshot: undefined,
              qc: undefined,
              tree: [],
              next: [],
              after: undefined,
              options: undefined,
              deadline: undefined,
              ready: undefined,
              from: undefined,
              pageNotes: undefined,
              closesGoal: false,
              openInGoal: [],
            } as CardFace,
          }
        : {}),
      merged: { topic: g.topic, ...(g.page ? { page: g.page } : {}), members: listed.map((i) => ({ id: i.id, ...(i.ref ? { ref: i.ref } : {}), ...(i.repo ? { repo: i.repo } : {}), ...(i.face?.title || i.title ? { title: i.face?.title || i.title } : {}) })) },
    } as T & { merged: MergedInfo };
    const at = out.indexOf(first);
    out = out.flatMap((i, n) => (n === at ? [merged] : is(i) ? [] : [i]));
    // its cards that keep their own card sit beside it
    beside.push({ ...g, members: [{ id: c.id }, ...(g.apart ?? [])] });
  }
  return stampCompact(out, { ...file, groups: beside });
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

/**
 * the world's groups. The home world: the first checkout its milestones track (milestone order) that holds the file; read
 * again only when it changes. Any other world (E948-S246): its own record kept by the console per workspace (`other`,
 * inbox/compactWorlds.ts), never a repo file another world's milestone happens to share.
 */
export function worldCompact(store: Pick<Store, "listMilestones"> & { tenant?: string }, reposRoot: string, other?: (world: string) => CompactFile | undefined): CompactFile | undefined {
  if (store.tenant && store.tenant !== DEFAULT_TENANT) return other?.(store.tenant);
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
