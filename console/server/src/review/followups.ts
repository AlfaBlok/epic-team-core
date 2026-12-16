import { stripInline } from "../adapters/markdown.js";
import { colsOf } from "../adapters/ledger.js";
import { cellText, splitRow } from "./rows.js";
import { ownerName } from "../identity.js";

/**
 * no review card closes and loses what
 * its work found next. A row in review names its follow-ups in its Next Action cell (the spine is the only source, L-45):
 *
 *   followups: started (F1 + F3), (F2 + F4); start Confirm and fix leads N1-N4 — N1 may write your
 *   secret store; park Isolated box per customer — big, can wait; confirm: yes — a report you read; completes:
 *
 * Items split by `;`. `started <codes>` are rows already opened (each with what it covers); `start <title> — <why>` is a
 * suggestion the team recommends starting now, `park <title> — <why>` one it recommends parking (`propose` reads as
 * start). `confirm: yes|no — <why>` says whether the owner must confirm it (Q1; a `no` row closes itself and never
 * reaches review). `completes: <Done-means id> | goal | ask` names what the row finishes. `none`: no follow-ups.
 * The older `Next steps:` label reads the same.
 */

export interface Suggestion {
  title: string;
  why?: string;
  /** The team's recommendation: the card's Start now / Park switch starts here. */
  recommend: "start" | "park";
  /** another goal this follow-up goes to (card `in:`); its switch is On / Off. */
  target?: string;
  quote?: string;
  targetName?: string;
  /** the follow-up is a drafted new goal (card `new:`): on readies it, off parks it. */
  kind?: "new";
  /** other personas that proposed the same thing. */
  also?: string[];
}

export interface StartedRef {
  ref: string;
  covers?: string;
}

export interface FollowupsCell {
  started: StartedRef[];
  suggested: Suggestion[];
  /** `confirm: auto — <why>`: a small sure change, closes itself (yes false, auto true). */
  confirm?: { yes: boolean; auto?: true; why?: string };
  /** A Done-means id, `goal` or `ask`. */
  completes?: string;
}

const LABEL = /\b(?:follow-?ups?|next steps?)\s*:\s*/i;
const SUGGEST = /^(start|park|propose[sd]?)\s*:?\s+(.+)$/i;
const WHY = /\s+(?:—|--|–)\s+/;
const CODE_COVERS = /\b([A-Z][A-Za-z0-9]*(?:-[A-Za-z]*\d+[a-z]?)+)\b(?:\s*\(([^)]*)\))?/g;

/** The follow-ups written in one cell (Next Action), or none. */
/**
 * E948-S243 (four presses in one world and one in another started steps his card meant parked): a decision button
 * parks when its answer (the words before the first colon, or the whole label) says not now (`Park: show me more
 * first`, `Park it: …`, `Keep looking: …`, `No: …`, `Not yet`), or its next step does (`Yes: park it`).
 */
export const PARK_ANSWER = /^(?:park|no|not now|not yet|later|wait|hold|keep looking|drop|stop)\b/i;
export const PARK_STEP = /^(?:park|drop|stop|leave|not now|not yet|keep it parked)\b/i;
export function parksPress(label: string): boolean {
  const i = label.indexOf(":");
  const answer = (i < 0 ? label : label.slice(0, i)).trim().replace(/^["'“]+/, "");
  const step = i < 0 ? "" : label.slice(i + 1).trim();
  return PARK_ANSWER.test(answer) || PARK_STEP.test(step);
}

/**
 * E948-S287 (the owner closed E948-S282 starting it: "a No that names work starts that work"; the Tejeda card's
 * "No: we search plots that keep 120 m²" read Ends here): a No that names new work after its colon, or a Keep looking
 * with words after it, still parks the card's own next steps, and starts the work it names as one new row. A No that
 * only defers or leaves things ("No: keep it as is", "No: park it", "No: ask me again later") names no work.
 * The web's review.tsx namedWork reads the same words for the button's Keeps going line.
 */
const NAMES_WORK_ANSWER = /^(?:no|nope|keep looking)\b/i;
const WORK_VERB = /^(?:search|look|find|plan|build|start|make|add|ship|fix|try|test|run|write|do|launch|send|change|move|redo|rework|book|buy|set up|price|compare|draft|design|research|scout|contact|call|list|go|get|focus|switch|use|show|keep (?:searching|looking))\b/i;
const DEFERS = /\b(?:later|again|next (?:week|month|year)|remind me|ask me)\b/i;
export function namedWork(label: string): string | undefined {
  const i = label.indexOf(":");
  if (i < 0) return undefined;
  const answer = label.slice(0, i).trim().replace(/^["'“]+/, "");
  const step = label.slice(i + 1).trim().replace(/["'”.]+$/, "").trim();
  if (!step || !NAMES_WORK_ANSWER.test(answer) || PARK_STEP.test(step) || DEFERS.test(step)) return undefined;
  if (/^keep looking\b/i.test(answer)) return `Keep looking: ${step}`;
  const work = step.replace(/^(?:(?:instead|then|so),?\s+|we\s+|the team\s+|let'?s\s+|you\s+)+/i, "").trim();
  if (!WORK_VERB.test(work)) return undefined;
  return work.charAt(0).toUpperCase() + work.slice(1);
}

export function parseFollowups(cell: string | undefined): FollowupsCell {
  const out: FollowupsCell = { started: [], suggested: [] };
  const m = cell ? LABEL.exec(cell) : null;
  if (!cell || !m) return out;
  for (const raw of cell.slice(m.index + m[0].length).split(/\s*;\s*/)) {
    const item = stripInline(raw).trim().replace(/\.$/, "");
    // E948-S291: "none (the single ticket path is E948-S290's card, not redone here)" starts nothing: a code named in its
    // reason is not a started follow-up (it made E948-S293's check Yes read "Keeps going" on E948-S290's card)
    if (!item || /^none\b/i.test(item)) continue;
    const conf = /^confirm\s*:?\s*(yes|no|auto)\b\s*(?:(?:—|--|–|:)\s*)?(.*)$/i.exec(item);
    if (conf) {
      out.confirm = { yes: conf[1].toLowerCase() === "yes", ...(conf[1].toLowerCase() === "auto" ? { auto: true as const } : {}), ...(conf[2].trim() ? { why: conf[2].trim() } : {}) };
      continue;
    }
    const comp = /^completes?\s*:?\s*(.+)$/i.exec(item);
    if (comp) {
      const c = comp[1].trim();
      out.completes = /^(the )?goal\b/i.test(c) ? "goal" : /^(your |the )?ask\b/i.test(c) ? "ask" : c.split(/\s+/)[0];
      continue;
    }
    const s = SUGGEST.exec(item);
    if (s) {
      const [title, ...why] = s[2].split(WHY);
      const w = why.join(" — ").trim();
      if (title.trim() && !/^none\.?$/i.test(title.trim())) out.suggested.push({ title: title.trim(), ...(w ? { why: w } : {}), recommend: /^park/i.test(s[1]) ? "park" : "start" });
      continue;
    }
    for (const c of item.replace(/^started\s*:?\s*/i, "").matchAll(CODE_COVERS)) {
      if (out.started.some((x) => x.ref === c[1])) continue;
      const covers = c[2]?.trim();
      out.started.push({ ref: c[1], ...(covers ? { covers } : {}) });
    }
  }
  return out;
}

/** What happened to a started follow-up, from its row's status. */
export type StepState = "live" | "running" | "parked" | "dropped" | "not found";

export function stepState(status: string): StepState {
  const s = stripInline(status).toLowerCase();
  if (!s) return "not found";
  if (/^(done|review|testing|merged|deployed|live)\b/.test(s)) return "live";
  if (/^(draft|deferred|parked)\b/.test(s)) return "parked";
  if (/^(superseded|cancell?ed|moved|dropped)\b/.test(s)) return "dropped";
  return "running";
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The code of the next new row after `ref`: same prefix (→ E59-S), one above the highest number in the text. */
export function nextCode(text: string, ref: string, taken: string[] = []): string {
  const m = /^(.*?)(\d+)[a-z]?$/.exec(ref);
  const prefix = m ? m[1] : `${ref}-`;
  let max = 0;
  for (const x of [text, ...taken].join("\n").matchAll(new RegExp(`(?<![\\w-])${escape(prefix)}(\\d+)[a-z]?(?![\\w-])`, "g"))) max = Math.max(max, Number(x[1]));
  return `${prefix}${max + 1}`;
}

/**
 * The code a follow-up row's number counts from : a row of epic n always takes the epic's next S number
 * (`E907-G20261113` → `E907-S0`, so its follow-ups are E907-S<next>, never the Gap finder's next daily-card id);
 * any other code keeps its own prefix as before.
 */
export function followupBase(ref: string): string {
  const e = /^E(\d+)-[A-Za-z]/.exec(ref);
  return e ? `E${e[1]}-S0` : ref;
}

export interface FollowupPick {
  title: string;
  why?: string;
  /** true: a `ready` row (Start now; the Delivery manager starts it); false: a parked `draft` row on the goal. */
  start: boolean;
}
/**
 * A started follow-up nobody can start alone: its title or why says it needs his Mac (a Mac-agent ticket on his Mac
 * list) or his yes (one ask in his inbox). It waits under that, never reads ready (two such rows once sat ready for
 * hours and woke the Delivery Manager as ready rows nobody is on).
 */
export type NeedsHim = "mac" | "yes";
const himWords = () => String.raw`(?:his|your|the owner'?s|${escape(ownerName())}'?s)`;
const needsMac = () => new RegExp(String.raw`\b(?:${himWords()}\s+(?:mac|macbook|laptop)|mac[- ]agent|mac (?:ticket|list))\b`, "i");
const needsYes = () => new RegExp(String.raw`\b(?:needs?|waits? (?:on|for)|on|after|with)\s+${himWords()}\s+(?:yes|ok|okay|approval|go[- ]ahead|sign[- ]off)\b`, "i");
export function needsHim(title: string, why?: string): NeedsHim | undefined {
  const t = `${title} ${why ?? ""}`;
  if (needsMac().test(t)) return "mac";
  if (needsYes().test(t)) return "yes";
  return undefined;
}
export type FollowupRow = { ref: string; title: string; status: "ready" | "draft" | "waiting"; needs?: NeedsHim; on?: string[] };

/**
 * A started follow-up whose words name another row that is still open (`once E907-S3 closes`) waits on that row,
 * never reads ready (one once sat ready over 18 hours behind a row in his review): its Deps cell names it and
 * its status reads `waiting (on <code>: turns ready when it closes, …)`; `releaseWaiting` readies it when that row closes.
 */
const ROW_CODE = /(?<![\w-])[A-Z][A-Z0-9]*-[A-Z]?\d+[a-z]?(?![\w-])/g;
const CLOSED_STATUS = /^\W*(done|superseded|dropped|cancell?ed|closed|folded|moved|dismissed)\b/i;
export const WAIT_ON_ROW = /^waiting \(on ((?:[A-Z][A-Z0-9]*-[A-Z]?\d+[a-z]?(?:, )?)+): turns ready when/;

/** The table cells of row `code` in `text` with its header names, or undefined. */
function ledgerRow(text: string, code: string): { line: number; cells: string[]; headers: string[] } | undefined {
  const raw = text.split("\n");
  let inFence = false;
  for (let i = 0; i < raw.length; i++) {
    if (/^\s*(```|~~~)/.test(raw[i])) inFence = !inFence;
    const l = raw[i].replace(/\r$/, "");
    if (inFence || !l.trim().startsWith("|")) continue;
    const cells = splitRow(l);
    if (stripInline(cells[0] ?? "") !== code) continue;
    let head = i;
    while (head > 0 && !SEP.test(raw[head].replace(/\r$/, ""))) head--;
    if (head === 0) return undefined;
    return { line: i, cells, headers: splitRow(raw[head - 1].replace(/\r$/, "")).map((h) => stripInline(h).toLowerCase()) };
  }
  return undefined;
}

/** Row `code`'s Status cell in `text` (undefined when the spine has no such row). */
export function rowStatus(text: string, code: string): string | undefined {
  const r = ledgerRow(text, code);
  if (!r) return undefined;
  const c = r.headers.findIndex((h) => /^(status|state)$/.test(h));
  return c >= 0 ? stripInline(r.cells[c] ?? "") : undefined;
}

/** Row `code`'s title cell in `text` (undefined when the spine has no such row or no title column). */
export function rowTitle(text: string, code: string): string | undefined {
  const r = ledgerRow(text, code);
  if (!r) return undefined;
  const c = colsOf(r.headers).title;
  return c >= 0 ? stripInline(r.cells[c] ?? "") : undefined;
}

/** The rows a follow-up's title or why names that are still open in this spine (never `ref`, the row being closed). */
export function openDeps(text: string, ref: string, title: string, why?: string): string[] {
  const named = [...new Set(`${title} ${why ?? ""}`.match(ROW_CODE) ?? [])].filter((c) => c !== ref);
  return named.filter((c) => {
    const s = rowStatus(text, c);
    return s !== undefined && !CLOSED_STATUS.test(s);
  });
}

/**
 * Row `closed` just closed: every row waiting on it (`waiting (on <codes>: turns ready when …`) whose rows are all
 * closed now reads `ready (<codes> closed <date>)` and its Next Action `worker`. Only those lines change.
 */
export function releaseWaiting(text: string, closed: string, date: string): { text: string; rows: string[] } {
  const raw = text.split("\n");
  const rows: string[] = [];
  let inFence = false;
  for (let i = 0; i < raw.length; i++) {
    if (/^\s*(```|~~~)/.test(raw[i])) inFence = !inFence;
    const l = raw[i].replace(/\r$/, "");
    if (inFence || !l.trim().startsWith("|") || !l.includes(closed)) continue;
    const code = stripInline(splitRow(l)[0] ?? "");
    const r = code ? ledgerRow(text, code) : undefined;
    if (!r || r.line !== i) continue;
    const cs = r.headers.findIndex((h) => /^(status|state)$/.test(h));
    const m = cs >= 0 ? WAIT_ON_ROW.exec(stripInline(r.cells[cs] ?? "")) : null;
    if (!m) continue;
    const on = m[1].split(", ");
    if (!on.includes(closed)) continue;
    if (on.some((c) => c !== closed && !CLOSED_STATUS.test(rowStatus(text, c) ?? "done"))) continue;
    const cells = [...r.cells];
    cells[cs] = cellText(`ready (${on.join(", ")} closed ${date})`);
    const cn = r.headers.findIndex((h) => /^next( action| step)?$/.test(h));
    if (cn >= 0 && cn < cells.length) cells[cn] = "worker";
    raw[i] = joinRow(cells) + (raw[i].endsWith("\r") ? "\r" : "");
    rows.push(code);
  }
  return { text: raw.join("\n"), rows };
}
export type FollowupEdit = { text: string; rows: FollowupRow[] } | { skip: string };

const SEP = /^\s*\|?\s*:?-{3,}/;
const joinRow = (cells: string[]) => `| ${cells.join(" | ")} |`;

/**
 * Add one ledger row per pick to the table that holds row `ref` (after its last row), each depending on `ref`, and set
 * `ref`'s followups to the started codes (the suggestions are rows now). Only those lines change; no picks, no edit.
 */
export function writeFollowups(text: string, ref: string, picks: FollowupPick[], date: string, who = ownerName(), taken: string[] = []): FollowupEdit {
  if (!picks.length) return { text, rows: [] };
  const raw = text.split("\n");
  const bare = (i: number) => raw[i].replace(/\r$/, "");
  let at = -1;
  let inFence = false;
  for (let i = 0; i < raw.length; i++) {
    if (/^\s*(```|~~~)/.test(raw[i])) inFence = !inFence;
    if (!inFence && bare(i).trim().startsWith("|") && stripInline(splitRow(bare(i))[0] ?? "") === ref) {
      at = i;
      break;
    }
  }
  if (at < 0) return { skip: `row ${ref} is not in this spine's ledger any more` };
  let head = at;
  while (head > 0 && !SEP.test(bare(head))) head--;
  if (!SEP.test(bare(head)) || head === 0) return { skip: `row ${ref} sits in no table with a header` };
  const headers = splitRow(bare(head - 1)).map((h) => stripInline(h).toLowerCase());
  let end = at;
  while (end + 1 < raw.length && bare(end + 1).trim().startsWith("|")) end++;
  const cNext = headers.findIndex((h) => /^next( action| step)?$/.test(h));
  const cr = raw[at].endsWith("\r") ? "\r" : "";

  // A pick a row of this table already carries (its title starts with the pick, its deps name `ref`) is that row,
  // never a second one: a late press on a card whose next step was started since once made a duplicate of a built step.
  const norm = (s: string) => stripInline(s).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const cTitle = headers.findIndex((h) => /^(title|task|item|description|scope|purpose|name|summary)$/.test(h));
  const cDeps = headers.findIndex((h) => /^(depends|deps)/.test(h));
  const already = (title: string): string | undefined => {
    const want = norm(title);
    if (!want || cTitle < 0 || cDeps < 0) return undefined;
    for (let i = head + 1; i <= end; i++) {
      const cells = splitRow(bare(i));
      if (!norm(cells[cTitle] ?? "").startsWith(want)) continue;
      if (!stripInline(cells[cDeps] ?? "").split(/[\s,]+/).includes(ref)) continue;
      return stripInline(cells[0] ?? "") || undefined;
    }
    return undefined;
  };
  const kept: string[] = [];
  const made: FollowupRow[] = [];
  const lines: string[] = [];
  for (const p of picks) {
    const has = already(p.title);
    if (has) {
      kept.push(has);
      continue;
    }
    const code = nextCode(text, followupBase(ref), [...taken, ...made.map((r) => r.ref)]);
    const needs = p.start ? needsHim(p.title, p.why) : undefined;
    const on = openDeps(text, ref, p.title, p.why);
    const waitsRow = p.start && !needs && on.length > 0;
    const status = needs || waitsRow ? ("waiting" as const) : p.start ? ("ready" as const) : ("draft" as const);
    const title = cellText(`${p.title}${p.why ? ` (${p.why})` : ""}: follow-up of ${ref}`);
    const cells = headers.map((h, i) => {
      if (i === 0) return code;
      if (/^role$/.test(h)) return "Ticket worker";
      if (/^owner/.test(h)) return "unassigned";
      if (/^(title|task|item|description|scope|purpose|name|summary)$/.test(h)) return title;
      if (/^(status|state)$/.test(h))
        return needs === "mac"
          ? cellText(`waiting (on ${who}'s Mac: its Mac-agent ticket on his Mac list, never a ready row)`)
          : needs === "yes"
            ? cellText(`waiting (on ${who}'s yes: its one ask in his inbox, never a ready row)`)
            : waitsRow
              ? cellText(`waiting (on ${on.join(", ")}: turns ready when ${on.length > 1 ? "they close" : "it closes"}, never a ready row)`)
              : status;
      if (/^(depends|deps)/.test(h)) return [ref, ...on].join(", ");
      if (/^base$/.test(h)) return "main";
      if (/evidence/.test(h)) return cellText(p.start ? `${who} started it when closing ${ref} ${date}` : `parked by ${who} when closing ${ref} ${date}`);
      if (/verified/.test(h)) return date;
      if (i === cNext)
        return needs === "mac"
          ? "Delivery Manager: write its Mac-agent ticket (scripts/laptop_ticket.py) unless one already carries it, then it waits there"
          : needs === "yes"
            ? "Delivery Manager: post its one coded ask under Waiting on unless one already asks it, then it waits on his answer"
            : waitsRow
              ? `worker once ${on.join(", ")} ${on.length > 1 ? "close" : "closes"} (the console readies it then; never dispatch before)`
              : p.start
              ? "worker"
              : `${who} starts it from the goal when wanted`;
      return "none";
    });
    lines.push(joinRow(cells) + cr);
    made.push({ ref: code, title: p.title, status, ...(needs ? { needs } : {}), ...(waitsRow ? { on } : {}) });
  }
  if (cNext >= 0) {
    const cells = splitRow(bare(at));
    while (cells.length <= cNext) cells.push("");
    const cur = cells[cNext];
    const p = parseFollowups(cur);
    const codes = [...p.started.filter((c) => c.ref !== ref).map((c) => (c.covers ? `${c.ref} (${c.covers})` : c.ref)), ...made.map((r) => r.ref)];
    for (const k of kept) if (!p.started.some((c) => c.ref === k) && !codes.includes(k)) codes.push(k);
    const m = LABEL.exec(cur);
    const before = m ? cur.slice(0, m.index).replace(/[\s;,.]+$/, "") : cur.trim();
    cells[cNext] = cellText(`${before ? `${before}; ` : ""}followups: started ${codes.join(", ")}`);
    raw[at] = joinRow(cells) + cr;
  }
  raw.splice(end + 1, 0, ...lines);
  return { text: raw.join("\n"), rows: made };
}

/** Tick a Done-means line (`- [ ] …` → `- [x] …`); undefined when the line is not there or already met. */
export function tickDoneMeans(text: string, id: string): string | undefined {
  const re = new RegExp(`^(\\s*[-*]\\s+)\\[ \\](\\s+\\**${escape(id)}\\b)`, "m");
  return re.test(text) ? text.replace(re, "$1[x]$2") : undefined;
}

/**
 * Close the goal: the Current State `Status:` line reads `done (closed by <who> <date>)`, and `## Outcome` carries the
 * `Verdict:` and `Outcome:` a closed spine needs (the EpicSpine pre-commit gate refuses a closed spine without
 * them, so "close the goal" failed with "not trackable: closed spine has no usable ## Outcome"). A worker's Outcome
 * sentence is kept; a missing one is the goal sentence. Its `Closed:` (and a generated `Outcome:`) end in CLOSED_MARK, so
 * a reopen takes out what the close wrote (the Verdict with them; the validator wants a bare Verdict word).
 */
export function closeGoalStatus(text: string, date: string, who = ownerName()): string | undefined {
  const lines = text.split("\n");
  let inState = false;
  let done = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i])) inState = /^##\s+current state\b/i.test(lines[i]);
    if (inState && /^Status:\s*/.test(lines[i])) {
      lines[i] = `Status: done (closed by ${who} ${date})`;
      done = true;
      break;
    }
  }
  return done ? closeOutcome(lines.join("\n"), date, who) : undefined;
}

/** Marks the Outcome lines the console wrote when the owner closed a goal (removed again on reopen). */
export const CLOSED_MARK = "(closed on the console's review list)";
const filled = (v: string | undefined) => !!v && !/^\s*(<[^>]*>|none|n\/a|-|tbd)?\s*$/i.test(v);

function closeOutcome(text: string, date: string, who: string): string {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => /^##\s+outcome\s*$/i.test(l));
  const stamp = [`Closed: ${date} by ${who} ${CLOSED_MARK}`];
  if (start < 0) {
    const goal = /^Goal sentence:\s*(.+)$/m.exec(text)?.[1] ?? /^##\s+Goal\s*\n+([^#\n].*)$/m.exec(text)?.[1] ?? /^#\s+(.+)$/m.exec(text)?.[1] ?? "the goal";
    const block = ["## Outcome", "", "Verdict: accomplished", `Outcome: ${goal.trim()} ${CLOSED_MARK}`, ...stamp, ""];
    const at = lines.findIndex((l) => /^##\s+current state\b/i.test(l));
    lines.splice(at < 0 ? lines.length : at, 0, ...block);
    return lines.join("\n");
  }
  let end = lines.findIndex((l, i) => i > start && /^##\s+/.test(l));
  if (end < 0) end = lines.length;
  const field = (k: string) => lines.slice(start + 1, end).find((l) => l.startsWith(`${k}:`))?.slice(k.length + 1).trim();
  const add: string[] = [];
  if (!filled(field("Verdict"))) add.push("Verdict: accomplished");
  if (!filled(field("Outcome"))) {
    const goal = /^Goal sentence:\s*(.+)$/m.exec(text)?.[1] ?? "the goal is met";
    add.push(`Outcome: ${goal.trim()} ${CLOSED_MARK}`);
  }
  if (!filled(field("Closed"))) add.push(...stamp);
  if (!add.length) return text;
  // drop placeholder lines of the fields being written, then put them right under the heading
  const keys = add.map((l) => l.slice(0, l.indexOf(":") + 1));
  const body = lines.slice(start + 1, end).filter((l) => !keys.some((k) => l.startsWith(k)));
  const rest = body[0]?.trim() === "" ? body.slice(1) : body;
  return [...lines.slice(0, start + 1), "", ...add, ...rest, ...lines.slice(end)].join("\n");
}

/** Reopen a goal the owner closed: `Status: active (reopened by <who> <date>)`; undefined when it is not closed by him. */
export function reopenGoalStatus(text: string, date: string, who = ownerName()): string | undefined {
  const lines = text.split("\n");
  let inState = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i])) inState = /^##\s+current state\b/i.test(lines[i]);
    if (inState && /^Status:\s*/.test(lines[i])) {
      if (!/^Status:\s*done \(closed by /i.test(lines[i])) return undefined;
      lines[i] = `Status: active (reopened by ${who} ${date})`;
      // the Outcome lines the close wrote go again (an active goal has no verdict yet)
      if (!lines.some((l) => /^Closed:/.test(l) && l.endsWith(CLOSED_MARK))) return lines.join("\n");
      return lines.filter((l) => !/^Verdict:/.test(l) && !(/^(Outcome|Closed):/.test(l) && l.endsWith(CLOSED_MARK))).join("\n");
    }
  }
  return undefined;
}

// ----------: follow-ups for another goal (the Gap finder's switches) ----------

/** The rows of the first table under `## <heading>` (header line index, separator, last row), or undefined. */
function tableUnder(raw: string[], heading: RegExp): { head: number; end: number; headers: string[] } | undefined {
  const bare = (i: number) => raw[i].replace(/\r$/, "");
  const at = raw.findIndex((l) => heading.test(l.replace(/\r$/, "")));
  if (at < 0) return undefined;
  for (let i = at + 1; i < raw.length; i++) {
    if (/^##\s/.test(bare(i))) return undefined;
    if (bare(i).trim().startsWith("|") && i + 1 < raw.length && SEP.test(bare(i + 1))) {
      let end = i + 1;
      while (end + 1 < raw.length && bare(end + 1).trim().startsWith("|")) end++;
      return { head: i, end, headers: splitRow(bare(i)).map((h) => stripInline(h).toLowerCase()) };
    }
  }
  return undefined;
}

export interface SwitchOn {
  title: string;
  why?: string;
  quote?: string;
  /** The card's row that offered it and its spine. */
  from: { ref: string; rel: string };
}

/**
 * the owner switched a follow-up on: one `ready` row at the end of the goal's Issue Ledger (his switch is his ready stamp,
 * root L-37), quoting his words, and one Decisions row saying so. Undefined code: the next `E<n>-S<k>` of the goal.
 */
export function addSwitchedOnRow(text: string, goalCode: string, on: SwitchOn, date: string, who = ownerName(), taken: string[] = []): { text: string; ref: string } | { skip: string } {
  const raw = text.split("\n");
  const t = tableUnder(raw, /^##\s+(issue ledger|ledger|backlog)\b/i);
  if (!t) return { skip: `${goalCode} has no Issue Ledger table` };
  const n = /^EPIC-(\d+)$/.exec(goalCode)?.[1];
  const ref = nextCode(text, n ? `E${n}-S0` : `${goalCode}-S0`, taken);
  const quote = on.quote ? ` Your words: ${on.quote}` : "";
  const title = cellText(`${on.title}${on.why ? `. Why: ${on.why}` : ""}.${quote}`);
  const cr = raw[t.end].endsWith("\r") ? "\r" : "";
  const cNext = t.headers.findIndex((h) => /^next( action| step)?$/.test(h));
  const cells = t.headers.map((h, i) => {
    if (i === 0) return ref;
    if (/^role$/.test(h)) return "Ticket worker";
    if (/^owner/.test(h)) return "unassigned";
    if (/^(title|task|item|description|scope|purpose|name|summary)$/.test(h)) return title;
    if (/^(status|state)$/.test(h)) return "ready";
    if (/^depends/.test(h)) return "none";
    if (/^base$/.test(h)) return "main";
    if (/evidence/.test(h)) return cellText(`${who} switched it on in ${on.from.ref} ${date}`);
    if (/verified/.test(h)) return date;
    if (i === cNext) return "worker";
    return "none";
  });
  raw.splice(t.end + 1, 0, joinRow(cells) + cr);
  const withRow = raw.join("\n");
  const d = addDecisionRow(withRow, {
    date,
    outcome: "accepted",
    decision: `${ref} ready on ${who}'s switch in ${on.from.ref} (root L-37): ${on.title}${on.quote ? `, his words ${on.quote}` : ""}`,
    summary: `${who} switched this follow-up on, so it is ready and the Delivery manager dispatches it`,
    evidence: on.from.rel,
    revisit: `${ref} review`,
  });
  return { text: d ?? withRow, ref };
}

/** One row at the end of the `## Decisions` table (cells matched by header), or undefined when there is no such table. */
export function addDecisionRow(text: string, d: { date: string; outcome: string; decision: string; summary: string; evidence: string; revisit: string }): string | undefined {
  const raw = text.split("\n");
  const t = tableUnder(raw, /^##\s+decisions\b/i);
  if (!t) return undefined;
  const cr = raw[t.end].endsWith("\r") ? "\r" : "";
  const cells = t.headers.map((h, i) => {
    if (/date/.test(h) || i === 0) return d.date;
    if (/outcome|status/.test(h)) return d.outcome;
    if (/decision|attempt/.test(h)) return cellText(d.decision);
    if (/summary|why/.test(h)) return cellText(d.summary);
    if (/evidence|source/.test(h)) return cellText(d.evidence);
    if (/revisit/.test(h)) return cellText(d.revisit);
    return "none";
  });
  raw.splice(t.end + 1, 0, joinRow(cells) + cr);
  return raw.join("\n");
}

/** The card row's Next Action after its switches: `followups: started (in); dismissed 2 (…)`. */
export function setSwitchedCell(text: string, ref: string, started: { ref: string; goal: string }[], dismissed: number): string {
  const raw = text.split("\n");
  const bare = (i: number) => raw[i].replace(/\r$/, "");
  const at = raw.findIndex((l) => l.trim().startsWith("|") && stripInline(splitRow(l.replace(/\r$/, ""))[0] ?? "") === ref);
  if (at < 0) return text;
  let head = at;
  while (head > 0 && !SEP.test(bare(head))) head--;
  if (head === 0) return text;
  const headers = splitRow(bare(head - 1)).map((h) => stripInline(h).toLowerCase());
  const cNext = headers.findIndex((h) => /^next( action| step)?$/.test(h));
  if (cNext < 0) return text;
  const cells = splitRow(bare(at));
  while (cells.length <= cNext) cells.push("");
  const parts = [
    ...(started.length ? [`started ${started.map((s) => `${s.ref} (in ${s.goal})`).join(", ")}`] : []),
    ...(dismissed ? [`dismissed ${dismissed} (Decisions)`] : []),
  ];
  cells[cNext] = cellText(`followups: ${parts.join("; ") || "none"}`);
  raw[at] = joinRow(cells) + (raw[at].endsWith("\r") ? "\r" : "");
  return raw.join("\n");
}

// ----------: a proposer persona's drafted new goal, switched on or off on its card ----------

/** Set one `Key: value` line of `## Current State` (added after `Status:` when missing); undefined without that section. */
function setStateField(text: string, key: string, value: string): string | undefined {
  const lines = text.split("\n");
  let inState = false;
  let statusAt = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i])) {
      if (inState) break;
      inState = /^##\s+current state\b/i.test(lines[i]);
      continue;
    }
    if (!inState) continue;
    const cr = lines[i].endsWith("\r") ? "\r" : "";
    if (lines[i].startsWith(`${key}:`)) {
      lines[i] = `${key}: ${value}${cr}`;
      return lines.join("\n");
    }
    if (lines[i].startsWith("Status:")) statusAt = i;
  }
  if (statusAt < 0) return undefined;
  lines.splice(statusAt + 1, 0, `${key}: ${value}`);
  return lines.join("\n");
}

/** The `Status:` value of `## Current State`, or undefined. */
export function stateStatus(text: string): string | undefined {
  const s = /^##\s+current state\b[^\n]*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/im.exec(text)?.[1];
  return s ? /^Status:\s*(.*)$/m.exec(s)?.[1]?.trim() : undefined;
}

export interface ProposalSwitch {
  title: string;
  /** The card's row that offered it (E76-I20261109) and its spine. */
  from: { ref: string; rel: string };
  /** Off: his one-line reason. */
  why?: string;
}

/**
 * the owner switched a proposed goal on (his D6 words: "when they come into approval, then they come with next steps,
 * basically, which are dispatch a delivery manager on this ticket"): the draft goal turns ready, its draft rows ready,
 * Next action "dispatch a Delivery Manager on it", with a Decisions row. A goal that is not a draft any more is left as
 * it is (`already`), so a late press never undoes a newer decision.
 */
export function readyProposedGoal(text: string, goalCode: string, on: ProposalSwitch, date: string, who = ownerName()): { text: string; already?: string } | { skip: string } {
  const status = stateStatus(text);
  if (status === undefined) return { skip: `${goalCode} has no Current State Status line` };
  if (!/^(draft|proposed)\b/i.test(status)) return { text, already: status };
  let t = text;
  for (const [k, v] of [
    ["Status", "ready"],
    ["Waiting on", "none"],
    ["Approved work", `all of it (${who} switched it on in ${on.from.ref} ${date})`],
    ["Next action", "dispatch a Delivery Manager on it"],
  ] as const)
    t = setStateField(t, k, v) ?? t;
  // its draft rows turn ready (his switch is his ready stamp, root L-37)
  const raw = t.split("\n");
  const tb = tableUnder(raw, /^##\s+(issue ledger|ledger|backlog)\b/i);
  if (tb) {
    const cStatus = tb.headers.findIndex((h) => /^(status|state)$/.test(h));
    const cNext = tb.headers.findIndex((h) => /^next( action| step)?$/.test(h));
    for (let i = tb.head + 2; i <= tb.end; i++) {
      const cr = raw[i].endsWith("\r") ? "\r" : "";
      const cells = splitRow(raw[i].replace(/\r$/, ""));
      if (cStatus < 0 || !/^draft\b/i.test(stripInline(cells[cStatus] ?? ""))) continue;
      cells[cStatus] = "ready";
      if (cNext >= 0 && cells.length > cNext) cells[cNext] = "worker";
      raw[i] = joinRow(cells) + cr;
    }
    t = raw.join("\n");
  }
  const d = addDecisionRow(t, {
    date,
    outcome: "accepted",
    decision: `${goalCode} ready on ${who}'s switch in ${on.from.ref} (root L-37): ${on.title}`,
    summary: `${who} switched this proposed goal on, so it is ready and a Delivery Manager is dispatched on it`,
    evidence: on.from.rel,
    revisit: `${goalCode} first review`,
  });
  return { text: d ?? t };
}

/** the owner switched a proposed goal off: it is deferred with his reason and never proposed again (a Decisions row says so). */
export function parkProposedGoal(text: string, goalCode: string, off: ProposalSwitch, date: string, who = ownerName()): { text: string; already?: string } | { skip: string } {
  const status = stateStatus(text);
  if (status === undefined) return { skip: `${goalCode} has no Current State Status line` };
  if (!/^(draft|proposed)\b/i.test(status)) return { text, already: status };
  let t = text;
  for (const [k, v] of [
    ["Status", `deferred (switched off by ${who} ${date})`],
    ["Waiting on", "none"],
    ["Next action", `none: ${who} switched it off, never proposed again`],
  ] as const)
    t = setStateField(t, k, v) ?? t;
  const d = addDecisionRow(t, {
    date,
    outcome: "dismissed",
    decision: `${goalCode} switched off by ${who} in ${off.from.ref}, never proposed again: ${off.title}`,
    summary: off.why || `${who} switched it off`,
    evidence: off.from.rel,
    revisit: "never",
  });
  return { text: d ?? t };
}

// ----------: an accepted recommendation becomes a ready row ----------

/** The goal an ask's code belongs to (`` →, `ROOT-A2` → ROOT), the prefix its new row's code takes. */
export function goalOfAsk(code: string | undefined): string | undefined {
  if (!code) return undefined;
  const e = /^E(\d+)-[A-Z]+\d+[a-z]?$/.exec(code);
  if (e) return `EPIC-${e[1]}`;
  const p = /^([A-Z][A-Z0-9]*)-[A-Z]+\d+[a-z]?$/.exec(code);
  return p ? p[1] : undefined;
}

/** What a recommendation asks him to approve, without the L-56 lead (`You approve: …`) or a trailing `?`. */
export function recommendationTitle(question: string): string {
  return stripInline(question)
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^you approve\s*:\s*/i, "")
    .replace(/\?+$/, "")
    .trim();
}

/**
 * he accepted
 * the recommendation in ask `code` (one Accept, or Accept all on a persona's set). His accept is the ready stamp (root
 * L-37): one `ready` row at the end of the spine's Issue Ledger naming the ask, and one Decisions row saying so. Skipped
 * (no second row) when a row for this ask is in the ledger already, so a retried answer job never adds two.
 */
export function addAcceptedAskRow(text: string, ask: { code: string; question: string; persona?: string }, date: string, who = ownerName(), taken: string[] = []): { text: string; ref: string } | { skip: string } {
  const goal = goalOfAsk(ask.code);
  if (!goal) return { skip: `${ask.code} names no goal to put the row in` };
  const mark = `${who} accepted ${ask.code}`;
  const raw = text.split("\n");
  const t = tableUnder(raw, /^##\s+(issue ledger|ledger|backlog)\b/i);
  if (!t) return { skip: `the spine of ${ask.code} has no Issue Ledger table` };
  for (let i = t.head + 2; i <= t.end; i++) if (raw[i].includes(`${mark} `)) return { skip: `row ${stripInline(splitRow(raw[i].replace(/\r$/, ""))[0] ?? "")} is there already for ${ask.code}` };
  const n = /^EPIC-(\d+)$/.exec(goal)?.[1];
  const ref = nextCode(text, n ? `E${n}-S0` : `${goal}-S0`, taken);
  const what = recommendationTitle(ask.question);
  const from = ask.persona ? ` (${ask.persona}'s recommendation)` : "";
  const title = cellText(`${what}${from}: ${who} accepted it in ${ask.code}, deliver it.`);
  const cr = raw[t.end].endsWith("\r") ? "\r" : "";
  const cNext = t.headers.findIndex((h) => /^next( action| step)?$/.test(h));
  const cells = t.headers.map((h, i) => {
    if (i === 0) return ref;
    if (/^role$/.test(h)) return "Ticket worker";
    if (/^owner/.test(h)) return "unassigned";
    if (/^(title|task|item|description|scope|purpose|name|summary)$/.test(h)) return title;
    if (/^(status|state)$/.test(h)) return "ready";
    if (/^depends/.test(h)) return "none";
    if (/^base$/.test(h)) return "main";
    if (/evidence/.test(h)) return cellText(`${mark} ${date} on the console`);
    if (/verified/.test(h)) return date;
    if (i === cNext) return "worker";
    return "none";
  });
  raw.splice(t.end + 1, 0, joinRow(cells) + cr);
  const withRow = raw.join("\n");
  const d = addDecisionRow(withRow, {
    date,
    outcome: "accepted",
    decision: `${ref} ready: ${who} accepted ${ask.code}${from} (root L-37): ${what}`,
    summary: `his accept is the ready stamp, so the Delivery manager dispatches it`,
    evidence: `${ask.code} answered line`,
    revisit: `${ref} review`,
  });
  return { text: d ?? withRow, ref };
}

/**
 * E948-S310 (the owner, vn_99361f5f, 8 Dec 21:14Z: "I will keep the Honor. Uh, the thing that is not clear to
 * me is why keep the Honor, uh, makes a new, a new round happen. If I keep the Honor, that's it. We can close it."):
 * a note on a card that only keeps, accepts or closes it closes the card (Mark complete) and never starts a round.
 * Plain rules, sentence by sentence: every sentence must keep or close, be filler, or wonder why a round started; at
 * least one must keep or close; a question mark, a negation of the close or any other sentence is an ask, so the note
 * still starts a round (the safe side).
 */
const KEEPS_OR_CLOSES = /\b(?:(?:i|we)(?:'ll| will| am going to| are going to|'m going to)? keep(?:ing)?\b|keep (?:it|this|that|the)\b|(?:we|you) can close\b|close (?:it|this|the card)\b|(?:please )?close\b$|that'?s it\b|mark (?:it )?(?:as )?complete\b|(?:it'?s|all) (?:done|good|fine)\b|done with (?:it|this)\b|i (?:bought|chose|picked|accept)\b|(?:sounds )?good,? (?:close|keep)\b)/i;
const NEGATES = /\b(?:not|don'?t|do not|never|no longer|won'?t|shouldn'?t|can'?t|cannot)\s+(?:\w+\s+)?(?:keep|close|complete)\b|\breturn\b|\bswap\b|\bexchange\b/i;
const FILLER = /^(?:(?:uh|um|ok(?:ay)?|yes|yeah|yep|great|perfect|thanks?(?: you)?|cool|fine|good|alright|so|well)[\s,.!]*)+$/i;
const ROUND_META = /\b(?:new,? (?:a )?(?:new )?round|round (?:happen|start)|another round|(?:a |the )?new iteration)\b/i;
export function keepsOrClosesOnly(note: string): boolean {
  const text = note.replace(/\s+/g, " ").trim();
  if (!text || text.includes("?")) return false;
  const sentences = text.split(/(?<=[.!;])\s+/).map((s) => s.replace(/^(?:(?:uh|um|and|so|ok(?:ay)?)[\s,]+)+/i, "").trim()).filter(Boolean);
  let closes = false;
  for (const s of sentences) {
    const bare = s.replace(/[.!;]+$/, "");
    if (!bare || FILLER.test(bare)) continue;
    if (NEGATES.test(bare)) return false;
    if (ROUND_META.test(bare)) continue;
    if (KEEPS_OR_CLOSES.test(bare)) { closes = true; continue; }
    return false;
  }
  return closes;
}
