import fs from "node:fs";
import { inside } from "../adapters/doc.js";
import { proseLines, stripInline } from "../adapters/markdown.js";
import type { SpinesWait } from "../adapters/tree.js";

/**
 * The file half of `scanTree` (refs.ts), on plain data so it can run on the tree worker thread: reading
 * every spine file of a milestone and matching its lines took ~2.2 s per 4 min on production's main thread.
 * The main thread walks the tree into a `ScanPlan` (no file reads); this reads the files and finds the references.
 * Same result as before the split; refs.ts keeps the regexes' doc.
 */
export interface ScanRow {
  /** stripInline(id) */
  id: string;
  /** stripInline(id), lower-cased */
  idLower: string;
  /** first word of stripInline(title), lower-cased, trailing `.:)` dropped (rowMatches) */
  first: string;
  key: string;
  closed: boolean;
}
export interface ScanPlan {
  /** each spine file once, with the node key of its first visit */
  files: { rel: string; key: string }[];
  /** ledger rows (non-dod nodes) by the file they sit in, in walk order */
  rowsByFile: Record<string, ScanRow[]>;
  waits: Record<string, SpinesWait[]>;
}

export interface RawRefOut {
  repo: string;
  code: string;
  path: string;
  line: number;
  row?: string;
  nodeKey?: string;
  closed: boolean;
  state?: SpinesWait["state"];
  rowUnmatched?: boolean;
  gloss?: string;
}
export interface RowAtOut {
  path: string;
  line?: number;
  nodeKey: string;
  closed: boolean;
}

export const WAITS_ON = /\bwaits?\s+on\s+`?([A-Za-z0-9][\w.-]*)\/([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*-A\d+)\b`?/gi;
export const WAITS_ON_LINE = /^\s*[-*]\s+\[waits?\s+on\s+`?(?:([A-Za-z0-9][\w.-]*)\/)?([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*-A\d+)`?(?:\s+row\s+([^\s\]]+))?\s*\]\s*(.*)$/i;
const AN_ASK_LINE = /^\s*[-*]\s+\[(?:ask|answered)\b/i;
const WAITING_ON_TEXT = /^\s*(?:[-*]\s+)?(?:\*\*)?Waiting on(?::\*\*|\*\*:|:)/i;

export function waitingOnLineRefs(spinesWaits: SpinesWait[], lines: string[]): SpinesWait[] {
  if (!spinesWaits.length) return [];
  const tagged = new Set<string>();
  for (const l of lines) {
    const m = WAITS_ON_LINE.exec(l);
    if (m) tagged.add(m[2].toLowerCase());
  }
  return spinesWaits.filter((w) => !tagged.has(w.code.toLowerCase()));
}

export function waitingOnTextLine(lines: string[]): number | undefined {
  const cs = lines.findIndex((l) => /^#{1,6}\s+current state\b/i.test(l));
  const i = lines.findIndex((l, n) => n >= Math.max(cs, 0) && WAITING_ON_TEXT.test(l));
  if (i >= 0) return i;
  const j = lines.findIndex((l) => WAITING_ON_TEXT.test(l));
  return j >= 0 ? j : undefined;
}

const firstCell = (l: string) => stripInline(l.trim().replace(/^\|/, "").split(/(?<!\\)\|/)[0] ?? "");

/** rowMatches (asks.ts) on a ScanRow */
const matches = (row: string, x: ScanRow) => {
  const want = stripInline(row).toLowerCase().replace(/[.:)]+$/, "");
  return x.idLower === want || (!!x.first && x.first === want);
};

export function scanPlan(plan: ScanPlan, repoDir: string, repoName: string): { waits: RawRefOut[]; rows: Map<string, RowAtOut> } {
  const waits: RawRefOut[] = [];
  const rows = new Map<string, RowAtOut>();
  for (const { rel, key } of plan.files) {
    const abs = inside(repoDir, rel);
    let lines: string[];
    try {
      lines = abs ? proseLines(fs.readFileSync(abs, "utf8")) : [];
    } catch {
      continue;
    }
    const rowNodes = plan.rowsByFile[rel] ?? [];
    const byId = new Map<string, ScanRow>();
    for (const x of rowNodes) if (!byId.has(x.idLower)) byId.set(x.idLower, x);
    const rowOf = (cell: string) => byId.get(cell.toLowerCase());
    const spinesWaits = plan.waits[rel] ?? [];
    lines.forEach((l, i) => {
      const ref = WAITS_ON_LINE.exec(l);
      if (ref) {
        const [, repo, code, row, gloss] = ref;
        const rn = row ? rowNodes.find((x) => matches(row, x)) : undefined;
        const sw = spinesWaits.find((w) => w.code.toLowerCase() === code.toLowerCase() && (!row || !w.row || w.row.toLowerCase() === row.toLowerCase()));
        waits.push({
          repo: repo ?? repoName,
          code,
          path: rel,
          line: i,
          ...(row ? { row } : {}),
          nodeKey: rn ? rn.key : key,
          closed: !!rn && rn.closed,
          ...(row && !rn ? { rowUnmatched: true } : {}),
          ...(sw ? { state: sw.state } : {}),
          ...(gloss.trim() ? { gloss: stripInline(gloss) } : {}),
        });
        return;
      }
      const isRow = l.trim().startsWith("|");
      const rn = isRow ? rowOf(firstCell(l)) : undefined;
      if (isRow) {
        const cell = firstCell(l).toLowerCase();
        if (rn && !rows.has(cell)) rows.set(cell, { path: rel, line: i, nodeKey: rn.key, closed: rn.closed });
      }
      if (AN_ASK_LINE.test(l)) return;
      for (const m of l.matchAll(WAITS_ON)) {
        waits.push({
          repo: m[1],
          code: m[2],
          path: rel,
          line: i,
          ...(rn ? { row: rn.id } : {}),
          nodeKey: rn ? rn.key : key,
          closed: !!rn && rn.closed,
        });
      }
    });
    const at = waitingOnTextLine(lines);
    for (const w of waitingOnLineRefs(spinesWaits, lines))
      waits.push({ repo: w.repo ?? repoName, code: w.code, path: rel, line: at ?? 0, nodeKey: key, closed: false, state: w.state });
  }
  return { waits, rows };
}
