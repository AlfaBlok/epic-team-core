/**
 * GET /api/scorecards?view=lite: the objectives read the Inbox's first draw needs, and nothing else (the owner's yes
 * 11 Dec on "a lighter inbox page", after that day's health check timed the inbox on a slow phone at 8.7 s with
 * /api/scorecards its biggest piece, 2.3 MB raw, 330 KB gzipped, about 1.9 s).
 *
 * The sidebar and the Inbox's goal filter read only: each objective's name, order, state, spines, milestone and idle
 * mark, its own key results (label, state, note, and of each work item only kind, status and state, for openWork), the
 * subtree's ids, spines and milestones (where a card belongs), and each spine's codes. Left out: the persona teams, the
 * unplaced work, each key result's plan, rules, source and evidence, the work items' titles and paths, the rows of
 * nested scorecards, and each spine's queue and boxes. A goal's own pages still read the whole answer.
 */
import type { ScorecardNode, ScorecardsBody } from "./scorecards.js";

type Row = NonNullable<ScorecardNode["keyResults"]>[number];
const DROP_NODE = new Set(["teams", "unplaced"]);
const DROP_ROW = new Set(["parts", "from", "evidence"]);
const WORK_KEEP = ["kind", "status", "state"] as const;

function liteRow(r: Row): Row {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(r)) if (!DROP_ROW.has(k)) out[k] = v;
  if (Array.isArray(r.work))
    out.work = r.work.map((w) => {
      const from = w as unknown as Record<string, unknown>;
      const o: Record<string, unknown> = {};
      for (const k of WORK_KEEP) if (from[k] !== undefined) o[k] = from[k];
      return o;
    });
  return out as unknown as Row;
}

function liteNode(n: ScorecardNode, depth: number): ScorecardNode {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(n)) if (!DROP_NODE.has(k)) out[k] = v;
  // the top objective keeps its rows (its ring and counts); a nested scorecard keeps its place, not its table
  out.rows = depth === 0 ? (n.rows ?? []).map(liteRow) : [];
  if (n.keyResults) out.keyResults = depth === 0 ? n.keyResults.map(liteRow) : [];
  out.children = (n.children ?? []).map((c) => liteNode(c, depth + 1));
  return out as unknown as ScorecardNode;
}

export function liteScorecards<T extends ScorecardsBody>(body: T): T {
  const spineInfo: ScorecardsBody["spineInfo"] = {};
  for (const [k, s] of Object.entries(body.spineInfo ?? {})) {
    const { boxes: _b, queue: _q, ...keep } = s;
    spineInfo[k] = { ...keep, boxes: [], queue: [] };
  }
  return { ...body, nodes: (body.nodes ?? []).map((n) => liteNode(n, 0)), spineInfo };
}
