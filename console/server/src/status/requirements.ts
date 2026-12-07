/**
 * Requirements first. The blueprint's rule (docs/blueprint/README.md, section Requirements): "Every request is sorted
 * first: new or existing requirement. An existing one joins its row, and the work goes to its open ticket and worker. A
 * new one becomes a red row with no plan. When you say something again, its row turns red and its plan is reread." The
 * owner's words, 7 Dec: "I'm not expecting you to create new tickets for the same thing. I'm expecting you to enrich the
 * context".
 *
 * `voice_passes.py held` sorts the point (its `requirement`); these edits write the answer in the same filing, through
 * the console's one spine writer: the row red and his words' id on the requirement (requirements.json beside the table,
 * where every quote id of his on a requirement is kept), or a new red row with no plan.
 */

/** the filing match's requirement answer (voice_passes.py sort_requirement). */
export interface RequirementSort {
  verdict: "existing" | "new" | "outside" | "none";
  id?: string;
  /** `<repo>/<repo-relative file>` of the table. */
  file?: string;
  text?: string;
  status?: string;
  plan?: string;
  open?: string[];
  why?: string;
  agree?: string;
}

type Edited = { text: string } | { skip: string };

/** the quote ids requirements.json keeps (a voice note, a chat line, a Log entry). */
export const QUOTE_ID = /^(vn_[0-9a-f]{6,}|ch_[0-9a-f]{6,}|e-[0-9a-f]{6})$/;
/** requirements.json: per requirement, its tickets, pages and every quote id of his. */
export const LEDGER = "requirements.json";

const cells = (l: string) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
const row = (cs: string[]) => `| ${cs.join(" | ")} |`;
const clean = (s: string) => s.replace(/\|/g, "/").replace(/\s+/g, " ").trim();

/** the `## Requirements` table of a file: its lines, header line index, header cells and the row lines (index, cells). */
function table(text: string): { lines: string[]; head: number; heads: string[]; rows: { k: number; cs: string[] }[] } | undefined {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => /^##\s+Requirements\b/.test(l));
  if (start < 0) return undefined;
  let end = lines.findIndex((l, k) => k > start && /^##\s/.test(l));
  if (end < 0) end = lines.length;
  let head = -1;
  const rows: { k: number; cs: string[] }[] = [];
  for (let k = start + 1; k < end; k++) {
    if (!/^\s*\|/.test(lines[k])) continue;
    if (head < 0) {
      head = k;
      continue;
    }
    const cs = cells(lines[k]);
    if (/^R\d+[a-z]?$/.test(cs[0] ?? "")) rows.push({ k, cs });
  }
  if (head < 0) return undefined;
  return { lines, head, heads: cells(lines[head]).map((h) => h.toLowerCase()), rows };
}

/** "red (said again 7 Dec, ch_1): <what it said before>": the row turns red when he says it again, its old words kept. */
export function saidAgainStatus(status: string, date: string, said: string): string {
  const rest = status.replace(/^\s*(red|amber|green)\b\s*(\(said again[^)]*\))?\s*:?\s*/i, "").trim();
  return clean(`red (said again ${date}, ${said})${rest ? `: ${rest}` : ""}`);
}

/** an existing requirement he speaks on again: the row turns red, so its plan is reread. */
export function enrichRequirement(text: string, id: string, o: { date: string; said: string }): Edited {
  const t = table(text);
  if (!t) return { skip: "the file has no Requirements table" };
  const r = t.rows.find((x) => x.cs[0] === id);
  if (!r) return { skip: `the Requirements table has no ${id}` };
  const st = t.heads.findIndex((h) => h.includes("status"));
  if (st < 0 || st >= r.cs.length) return { skip: "the Requirements table has no status column" };
  const cs = [...r.cs];
  cs[st] = saidAgainStatus(cs[st], o.date, o.said);
  const lines = [...t.lines];
  lines[r.k] = row(cs);
  return { text: lines.join("\n") };
}

/** a new requirement: a red row with no plan at the end of the table (its only ticket writes the plan). */
export function addRequirement(text: string, o: { id: string; title: string; date: string }): Edited & { id?: string } {
  const t = table(text);
  if (!t) return { skip: "the file has no Requirements table" };
  if (t.rows.some((x) => (x.cs[1] ?? "").toLowerCase() === clean(o.title).toLowerCase())) return { skip: "the table already has this requirement" };
  const nums = t.rows.map((x) => Number(/^R(\d+)/.exec(x.cs[0])?.[1] ?? -1));
  const id = t.rows.some((x) => x.cs[0] === o.id) ? `R${Math.max(...nums) + 1}` : o.id;
  const cs = t.heads.map((h, k) => (k === 0 ? id : h.includes("requirement") ? clean(o.title) : h.includes("status") ? `red: new ${o.date}, no plan` : h.includes("plan") ? "no plan" : ""));
  const last = t.rows.length ? t.rows[t.rows.length - 1].k : t.head + 1;
  const lines = [...t.lines];
  lines.splice(last + 1, 0, row(cs));
  return { text: lines.join("\n"), id };
}

/** his words' id joins the requirement in requirements.json (ids are only added, never dropped). */
export function quoteRequirement(json: string, id: string, said: string): Edited {
  if (!QUOTE_ID.test(said)) return { skip: `${said} is not a quote id` };
  let d: { requirements?: Record<string, { tickets: string[]; pages: string[]; quotes: string[]; compactedAt: string }> };
  try {
    d = json.trim() ? JSON.parse(json) : {};
  } catch {
    return { skip: `${LEDGER} is not JSON` };
  }
  const all = (d.requirements ??= {});
  const e = (all[id] ??= { tickets: [], pages: [], quotes: [], compactedAt: "" });
  if (e.quotes.includes(said)) return { skip: `${id} already keeps ${said}` };
  e.quotes.push(said);
  return { text: `${JSON.stringify(d, null, 2)}\n` };
}

/** the words a new ticket carries so it names its requirement (the gates' `Req: R<n>`; a no-plan one writes its plan). */
export function requirementLine(r: RequirementSort, id = r.id): string {
  if (!id) return "";
  return r.verdict === "new" || /^\s*(no plan|not agreed)\b/i.test(r.plan ?? "")
    ? `Req: ${id}, new, no plan yet: this ticket writes the plan first`
    : `Req: ${id}, plan: ${clean(r.plan ?? "")}`;
}
